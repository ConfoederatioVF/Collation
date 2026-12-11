//Import modules
let crypto = require("crypto");
let fs = require("fs");
let path = require("path");

//Initialise functions
{
  let BUSY_ERR_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);
  let CHUNK_SIZE = 1024*1024;
  let YIELD_EVERY_CHUNKS = 8;

  let STATE_WAIT_OPEN = 0;
  let STATE_WAIT_KEY = 1;
  let STATE_IN_KEY = 2;
  let STATE_WAIT_COLON = 3;
  let STATE_WAIT_VAL = 4;
  let STATE_IN_VAL = 5;
  let STATE_DONE = 9;

  let reconciler_stream_patcher = {
    /**
     * Yields control back to the Node event loop so concurrent HTTP handlers stay responsive.
     * @alias reconciler_stream_patcher.yieldTick
     *
     * @returns {Promise<void>}
     */
    yieldTick () {
      return new Promise(function (arg0_resolve) {
        setImmediate(arg0_resolve);
      });
    },

    /**
     * Atomically renames a staging file to target with Windows lock retry semantics.
     * @alias reconciler_stream_patcher.atomicRenameWithRetry
     *
     * @param {string} arg0_tmp_path
     * @param {string} arg1_target_path
     */
    atomicRenameWithRetry (arg0_tmp_path, arg1_target_path) {
      let target_path = arg1_target_path;
      let tmp_path = arg0_tmp_path;

      fs.mkdirSync(path.dirname(target_path), { recursive: true });
      for (let i = 0; i < 12; i++) {
        try {
          fs.renameSync(tmp_path, target_path);
          return;
        } catch (err) {
          if (!err || !BUSY_ERR_CODES.has(err.code) || i === 11) {
            if (fs.existsSync(tmp_path)) {
              try { fs.unlinkSync(tmp_path); } catch (e) {}
            }
            throw err;
          }
          let until_ms = Date.now() + 20*(i + 1);
          while (Date.now() < until_ms) {}
        }
      }
    },

    /**
     * Writes an entire Buffer sequentially to an open file descriptor and updates SHA-256.
     * @alias reconciler_stream_patcher.writeBufferSync
     *
     * @param {number} arg0_fd
     * @param {Buffer} arg1_buf
     * @param {crypto.Hash|null} arg2_hasher
     *
     * @returns {number}
     */
    writeBufferSync (arg0_fd, arg1_buf, arg2_hasher) {
      let buf = arg1_buf;
      let offset = 0;

      while (offset < buf.length) {
        offset += fs.writeSync(arg0_fd, buf, offset, buf.length - offset);
      }
      if (arg2_hasher) arg2_hasher.update(buf);
      return buf.length;
    },

    /**
     * Copies a byte range from src_fd to tmp_fd using a reusable 1 MiB buffer and event-loop yields.
     * @alias reconciler_stream_patcher.copyRangeAsync
     *
     * @param {number} arg0_src_fd
     * @param {number} arg1_tmp_fd
     * @param {number} arg2_start
     * @param {number} arg3_end
     * @param {Buffer} arg4_copy_buf
     * @param {crypto.Hash|null} arg5_hasher
     *
     * @returns {Promise<number>}
     */
    async copyRangeAsync (arg0_src_fd, arg1_tmp_fd, arg2_start, arg3_end, arg4_copy_buf, arg5_hasher) {
      let chunk_cnt = 0;
      let pos = arg2_start;
      let total = 0;

      while (pos < arg3_end) {
        let to_read = Math.min(arg4_copy_buf.length, arg3_end - pos);
        let n_read = fs.readSync(arg0_src_fd, arg4_copy_buf, 0, to_read, pos);
        if (n_read <= 0) break;
        let view = arg4_copy_buf.subarray(0, n_read);
        this.writeBufferSync(arg1_tmp_fd, view, arg5_hasher);
        pos += n_read;
        total += n_read;
        chunk_cnt++;
        if (chunk_cnt % YIELD_EVERY_CHUNKS === 0) await this.yieldTick();
      }
      return total;
    },

    /**
     * Streams a full file copy atomically with periodic event-loop yields and low fixed memory.
     * @alias reconciler_stream_patcher.streamCopyFileAtomic
     *
     * @param {string} arg0_src_path
     * @param {string} arg1_dest_path
     *
     * @returns {Promise<number>}
     */
    async streamCopyFileAtomic (arg0_src_path, arg1_dest_path) {
      let copy_buf = Buffer.allocUnsafe(CHUNK_SIZE);
      let dest_path = arg1_dest_path;
      let file_size = fs.statSync(arg0_src_path).size;
      let src_fd = fs.openSync(arg0_src_path, "r");
      let tmp_path = `${dest_path}.tmp.${process.pid}.${Date.now()}`;
      let tmp_fd = -1;

      fs.mkdirSync(path.dirname(dest_path), { recursive: true });
      try {
        tmp_fd = fs.openSync(tmp_path, "w");
        let written = await this.copyRangeAsync(src_fd, tmp_fd, 0, file_size, copy_buf, null);
        fs.closeSync(tmp_fd);
        tmp_fd = -1;
        fs.closeSync(src_fd);
        src_fd = -1;
        this.atomicRenameWithRetry(tmp_path, dest_path);
        return written;
      } finally {
        if (tmp_fd >= 0) {
          try { fs.closeSync(tmp_fd); } catch (e) {}
        }
        if (src_fd >= 0) {
          try { fs.closeSync(src_fd); } catch (e) {}
        }
      }
    },

    /**
     * Scans a top-level JSON Object file descriptor once, indexing entry spans and extracting target keys.
     * @alias reconciler_stream_patcher.scanJsonObjectFd
     *
     * @param {number} arg0_src_fd
     * @param {Set<string>} arg1_target_keys
     * @param {Buffer} [arg2_read_buf]
     *
     * @returns {Promise<Object>}
     */
    async scanJsonObjectFd (arg0_src_fd, arg1_target_keys, arg2_read_buf) {
      let ends = [];
      let extracted = {};
      let read_buf = Buffer.isBuffer(arg2_read_buf) ? arg2_read_buf : Buffer.allocUnsafe(CHUNK_SIZE);
      let src_fd = arg0_src_fd;
      let starts = [];
      let target_idx_by_key = new Map();
      let target_keys = arg1_target_keys instanceof Set ? arg1_target_keys : new Set();

      let capture_val = false;
      let chunk_count = 0;
      let current_key = "";
      let depth = 0;
      let entry_start = -1;
      let escaped = false;
      let file_pos = 0;
      let in_str = false;
      let key_chunks = [];
      let state = STATE_WAIT_OPEN;
      let val_chunks = null;
      let val_mode = "";

      while (state !== STATE_DONE) {
        let n_read = fs.readSync(src_fd, read_buf, 0, read_buf.length, file_pos);
        if (n_read <= 0) break;

        let key_slice_start = (state === STATE_IN_KEY) ? 0 : -1;
        let val_slice_start = (state === STATE_IN_VAL && capture_val) ? 0 : -1;

        for (let p = 0; p < n_read; p++) {
          let b = read_buf[p];
          let abs_pos = file_pos + p;

          if (state === STATE_IN_VAL) {
            if (val_mode === "compound") {
              if (in_str) {
                if (escaped) escaped = false;
                else if (b === 0x5C) escaped = true;
                else if (b === 0x22) in_str = false;
              } else if (b === 0x22) {
                in_str = true;
              } else if (b === 0x7B || b === 0x5B) {
                depth++;
              } else if (b === 0x7D || b === 0x5D) {
                depth--;
                if (depth === 1) {
                  let idx = starts.length;
                  starts.push(entry_start);
                  ends.push(abs_pos + 1);
                  if (capture_val) {
                    if (val_slice_start >= 0 && p + 1 > val_slice_start) {
                      val_chunks.push(Buffer.from(read_buf.subarray(val_slice_start, p + 1)));
                    }
                    extracted[current_key] = JSON.parse(Buffer.concat(val_chunks).toString("utf8"));
                    target_idx_by_key.set(current_key, idx);
                    val_chunks = null;
                    capture_val = false;
                    val_slice_start = -1;
                  }
                  state = STATE_WAIT_KEY;
                }
              }
            } else if (val_mode === "str") {
              if (escaped) escaped = false;
              else if (b === 0x5C) escaped = true;
              else if (b === 0x22) {
                let idx = starts.length;
                starts.push(entry_start);
                ends.push(abs_pos + 1);
                if (capture_val) {
                  if (val_slice_start >= 0 && p + 1 > val_slice_start) {
                    val_chunks.push(Buffer.from(read_buf.subarray(val_slice_start, p + 1)));
                  }
                  extracted[current_key] = JSON.parse(Buffer.concat(val_chunks).toString("utf8"));
                  target_idx_by_key.set(current_key, idx);
                  val_chunks = null;
                  capture_val = false;
                  val_slice_start = -1;
                }
                in_str = false;
                state = STATE_WAIT_KEY;
              }
            } else {
              if (b === 0x2C || b === 0x7D || b <= 0x20) {
                let idx = starts.length;
                starts.push(entry_start);
                ends.push(abs_pos);
                if (capture_val) {
                  if (val_slice_start >= 0 && p > val_slice_start) {
                    val_chunks.push(Buffer.from(read_buf.subarray(val_slice_start, p)));
                  }
                  extracted[current_key] = JSON.parse(Buffer.concat(val_chunks).toString("utf8"));
                  target_idx_by_key.set(current_key, idx);
                  val_chunks = null;
                  capture_val = false;
                  val_slice_start = -1;
                }
                if (b === 0x7D) {
                  depth = 0;
                  state = STATE_DONE;
                  break;
                }
                state = STATE_WAIT_KEY;
              }
            }
            continue;
          }

          if (state === STATE_IN_KEY) {
            if (escaped) {
              escaped = false;
            } else if (b === 0x5C) {
              escaped = true;
            } else if (b === 0x22) {
              if (key_slice_start >= 0 && p + 1 > key_slice_start) {
                key_chunks.push(Buffer.from(read_buf.subarray(key_slice_start, p + 1)));
              }
              current_key = JSON.parse(Buffer.concat(key_chunks).toString("utf8"));
              key_chunks = [];
              key_slice_start = -1;
              capture_val = target_keys.has(current_key);
              val_chunks = capture_val ? [] : null;
              in_str = false;
              state = STATE_WAIT_COLON;
            }
            continue;
          }

          if (state === STATE_WAIT_KEY) {
            if (b <= 0x20 || b === 0x2C) continue;
            if (b === 0x7D) {
              depth = 0;
              state = STATE_DONE;
              break;
            }
            if (b === 0x22) {
              entry_start = abs_pos;
              key_chunks = [];
              key_slice_start = p;
              escaped = false;
              in_str = true;
              state = STATE_IN_KEY;
            }
            continue;
          }

          if (state === STATE_WAIT_COLON) {
            if (b === 0x3A) state = STATE_WAIT_VAL;
            continue;
          }

          if (state === STATE_WAIT_VAL) {
            if (b <= 0x20) continue;
            state = STATE_IN_VAL;
            if (capture_val) val_slice_start = p;
            if (b === 0x22) {
              val_mode = "str";
              in_str = true;
              escaped = false;
            } else if (b === 0x7B || b === 0x5B) {
              val_mode = "compound";
              in_str = false;
              escaped = false;
              depth = 2;
            } else {
              val_mode = "prim";
            }
            continue;
          }

          if (state === STATE_WAIT_OPEN) {
            if (b === 0x7B) {
              depth = 1;
              state = STATE_WAIT_KEY;
            }
          }
        }

        if (state === STATE_IN_KEY && key_slice_start >= 0 && n_read > key_slice_start) {
          key_chunks.push(Buffer.from(read_buf.subarray(key_slice_start, n_read)));
        }
        if (state === STATE_IN_VAL && capture_val && val_slice_start >= 0 && n_read > val_slice_start) {
          val_chunks.push(Buffer.from(read_buf.subarray(val_slice_start, n_read)));
        }

        file_pos += n_read;
        chunk_count++;
        if (chunk_count % YIELD_EVERY_CHUNKS === 0) await this.yieldTick();
      }

      return {
        ends: ends,
        extracted: extracted,
        starts: starts,
        target_idx_by_key: target_idx_by_key
      };
    },

    /**
     * Read-only streaming extraction of target keys from a large JSON Object shard without creating temp files.
     * @alias reconciler_stream_patcher.extractKeysFromJsonObjectFile
     *
     * @param {string} arg0_src_path
     * @param {Set<string>} arg1_target_keys
     *
     * @returns {Promise<Object>}
     */
    async extractKeysFromJsonObjectFile (arg0_src_path, arg1_target_keys) {
      let target_keys = arg1_target_keys instanceof Set ? arg1_target_keys : new Set();
      if (target_keys.size === 0 || !fs.existsSync(arg0_src_path)) return {};

      let read_buf = Buffer.allocUnsafe(CHUNK_SIZE);
      let src_fd = fs.openSync(arg0_src_path, "r");
      try {
        let scan = await this.scanJsonObjectFd(src_fd, target_keys, read_buf);
        return scan.extracted;
      } finally {
        try { fs.closeSync(src_fd); } catch (e) {}
      }
    },

    /**
     * Patches a large top-level JSON Object file using streaming index + raw-byte splicing.
     * @alias reconciler_stream_patcher.patchJsonObjectFile
     *
     * @param {string} arg0_src_path
     * @param {string} arg1_tmp_path
     * @param {Set<string>} arg2_target_keys
     * @param {Function} arg3_mutate_fn
     *
     * @returns {Promise<Object>}
     */
    async patchJsonObjectFile (arg0_src_path, arg1_tmp_path, arg2_target_keys, arg3_mutate_fn) {
      let mutate_fn = arg3_mutate_fn;
      let src_path = arg0_src_path;
      let target_keys = arg2_target_keys instanceof Set ? arg2_target_keys : new Set();
      let tmp_path = arg1_tmp_path;

      let old_bytes = fs.statSync(src_path).size;
      let read_buf = Buffer.allocUnsafe(CHUNK_SIZE);
      let src_fd = fs.openSync(src_path, "r");

      try {
        let scan = await this.scanJsonObjectFd(src_fd, target_keys, read_buf);
        let ends = scan.ends;
        let extracted = scan.extracted;
        let starts = scan.starts;
        let target_idx_by_key = scan.target_idx_by_key;

        let mod = mutate_fn(extracted);
        if (!mod || !mod.dirty) {
          return {
            dirty: false,
            new_bytes: old_bytes,
            new_count: starts.length,
            old_bytes: old_bytes,
            old_count: starts.length,
            sha256: ""
          };
        }

        let deleted_keys = mod.deleted_keys || new Set();
        let inserted_keys = Array.isArray(mod.inserted_keys) ? mod.inserted_keys : [];
        let replaced_keys = mod.replaced_keys || new Set();

        let special_by_idx = new Map();
        for (let dk of deleted_keys) {
          let idx = target_idx_by_key.get(dk);
          if (idx !== undefined) special_by_idx.set(idx, { action: "delete", key: dk });
        }
        for (let rk of replaced_keys) {
          if (deleted_keys.has(rk)) continue;
          let idx = target_idx_by_key.get(rk);
          if (idx !== undefined) special_by_idx.set(idx, { action: "replace", key: rk });
        }

        fs.mkdirSync(path.dirname(tmp_path), { recursive: true });
        let tmp_fd = fs.openSync(tmp_path, "w");
        let hasher = crypto.createHash("sha256");
        let bytes_written = 0;
        let emitted = 0;

        try {
          bytes_written += this.writeBufferSync(tmp_fd, Buffer.from("{", "utf8"), hasher);

          let idx = 0;
          while (idx < starts.length) {
            if (!special_by_idx.has(idx)) {
              let run_start = idx;
              while (idx + 1 < starts.length && !special_by_idx.has(idx + 1) && starts[idx + 1] > ends[idx]) {
                idx++;
              }
              let run_end = idx;
              if (emitted > 0) bytes_written += this.writeBufferSync(tmp_fd, Buffer.from(",", "utf8"), hasher);
              bytes_written += await this.copyRangeAsync(src_fd, tmp_fd, starts[run_start], ends[run_end], read_buf, hasher);
              emitted += (run_end - run_start + 1);
              idx++;
            } else {
              let sp = special_by_idx.get(idx);
              if (sp.action === "replace") {
                if (emitted > 0) bytes_written += this.writeBufferSync(tmp_fd, Buffer.from(",", "utf8"), hasher);
                let out_entry = Buffer.from(`${JSON.stringify(sp.key)}:${JSON.stringify(extracted[sp.key])}`, "utf8");
                bytes_written += this.writeBufferSync(tmp_fd, out_entry, hasher);
                emitted++;
              }
              idx++;
            }
          }

          for (let i = 0; i < inserted_keys.length; i++) {
            let ik = inserted_keys[i];
            if (deleted_keys.has(ik)) continue;
            if (emitted > 0) bytes_written += this.writeBufferSync(tmp_fd, Buffer.from(",", "utf8"), hasher);
            let ins_entry = Buffer.from(`${JSON.stringify(ik)}:${JSON.stringify(extracted[ik])}`, "utf8");
            bytes_written += this.writeBufferSync(tmp_fd, ins_entry, hasher);
            emitted++;
          }

          bytes_written += this.writeBufferSync(tmp_fd, Buffer.from("}", "utf8"), hasher);
          fs.closeSync(tmp_fd);
          tmp_fd = -1;

          return {
            dirty: true,
            new_bytes: bytes_written,
            new_count: emitted,
            old_bytes: old_bytes,
            old_count: starts.length,
            sha256: hasher.digest("hex")
          };
        } finally {
          if (tmp_fd >= 0) {
            try { fs.closeSync(tmp_fd); } catch (e) {}
          }
        }
      } finally {
        try { fs.closeSync(src_fd); } catch (e) {}
      }
    },

    /**
     * Extracts the top-level "key" property string from a single compact JSON element Buffer.
     * @alias reconciler_stream_patcher.extractElementKeyFast
     *
     * @param {Buffer} arg0_elem_buf
     *
     * @returns {string}
     */
    extractElementKeyFast (arg0_elem_buf) {
      let buf = arg0_elem_buf;
      let depth = 0;
      let escaped = false;
      let in_str = false;
      let next_is_key_val = false;
      let str_start = -1;

      for (let i = 0; i < buf.length; i++) {
        let b = buf[i];
        if (in_str) {
          if (escaped) escaped = false;
          else if (b === 0x5C) escaped = true;
          else if (b === 0x22) {
            in_str = false;
            if (depth === 1) {
              let lit = buf.subarray(str_start, i + 1).toString("utf8");
              let parsed_str = JSON.parse(lit);
              if (next_is_key_val) return parsed_str;
              if (parsed_str === "key") {
                let k = i + 1;
                while (k < buf.length && buf[k] <= 0x20) k++;
                if (k < buf.length && buf[k] === 0x3A) {
                  k++;
                  while (k < buf.length && buf[k] <= 0x20) k++;
                  if (k < buf.length && buf[k] === 0x22) next_is_key_val = true;
                }
              }
            }
          }
        } else if (b === 0x22) {
          in_str = true;
          escaped = false;
          str_start = i;
        } else if (b === 0x7B || b === 0x5B) {
          depth++;
        } else if (b === 0x7D || b === 0x5D) {
          depth--;
        }
      }
      return "";
    },

    /**
     * Patches a top-level JSON Array of settlement metadata objects using streaming byte splicing.
     * @alias reconciler_stream_patcher.patchJsonArrayFile
     *
     * @param {string} arg0_src_path
     * @param {string} arg1_tmp_path
     * @param {Set<string>} arg2_target_keys
     * @param {Function} arg3_mutate_fn
     *
     * @returns {Promise<Object>}
     */
    async patchJsonArrayFile (arg0_src_path, arg1_tmp_path, arg2_target_keys, arg3_mutate_fn) {
      let mutate_fn = arg3_mutate_fn;
      let src_path = arg0_src_path;
      let target_keys = arg2_target_keys instanceof Set ? arg2_target_keys : new Set();
      let tmp_path = arg1_tmp_path;

      let ends = [];
      let extracted = {};
      let old_bytes = fs.statSync(src_path).size;
      let read_buf = Buffer.allocUnsafe(CHUNK_SIZE);
      let src_fd = fs.openSync(src_path, "r");
      let starts = [];
      let target_idx_by_key = new Map();

      try {
        let chunk_count = 0;
        let depth = 0;
        let elem_chunks = null;
        let elem_start = -1;
        let escaped = false;
        let file_pos = 0;
        let in_str = false;
        let state = STATE_WAIT_OPEN;

        while (state !== STATE_DONE) {
          let n_read = fs.readSync(src_fd, read_buf, 0, read_buf.length, file_pos);
          if (n_read <= 0) break;

          let elem_slice_start = (depth >= 2) ? 0 : -1;

          for (let p = 0; p < n_read; p++) {
            let b = read_buf[p];
            let abs_pos = file_pos + p;

            if (depth >= 2) {
              if (in_str) {
                if (escaped) escaped = false;
                else if (b === 0x5C) escaped = true;
                else if (b === 0x22) in_str = false;
              } else if (b === 0x22) {
                in_str = true;
              } else if (b === 0x7B || b === 0x5B) {
                depth++;
              } else if (b === 0x7D || b === 0x5D) {
                depth--;
                if (depth === 1) {
                  let idx = starts.length;
                  starts.push(elem_start);
                  ends.push(abs_pos + 1);
                  if (elem_slice_start >= 0 && p + 1 > elem_slice_start) {
                    elem_chunks.push(Buffer.from(read_buf.subarray(elem_slice_start, p + 1)));
                  }
                  let elem_buf = Buffer.concat(elem_chunks);
                  elem_chunks = null;
                  elem_slice_start = -1;

                  let elem_key = this.extractElementKeyFast(elem_buf);
                  if (elem_key && target_keys.has(elem_key)) {
                    extracted[elem_key] = JSON.parse(elem_buf.toString("utf8"));
                    target_idx_by_key.set(elem_key, idx);
                  }
                }
              }
              continue;
            }

            if (state === STATE_WAIT_OPEN) {
              if (b === 0x5B) {
                depth = 1;
                state = STATE_WAIT_KEY;
              }
              continue;
            }

            if (b <= 0x20 || b === 0x2C) continue;
            if (b === 0x5D) {
              depth = 0;
              state = STATE_DONE;
              break;
            }
            if (b === 0x7B) {
              elem_start = abs_pos;
              elem_chunks = [];
              elem_slice_start = p;
              depth = 2;
              in_str = false;
              escaped = false;
            }
          }

          if (depth >= 2 && elem_slice_start >= 0 && n_read > elem_slice_start) {
            elem_chunks.push(Buffer.from(read_buf.subarray(elem_slice_start, n_read)));
          }

          file_pos += n_read;
          chunk_count++;
          if (chunk_count % YIELD_EVERY_CHUNKS === 0) await this.yieldTick();
        }

        let mod = mutate_fn(extracted);
        if (!mod || !mod.dirty) {
          return {
            dirty: false,
            new_bytes: old_bytes,
            new_count: starts.length,
            old_bytes: old_bytes,
            old_count: starts.length,
            sha256: ""
          };
        }

        let deleted_keys = mod.deleted_keys || new Set();
        let inserted_keys = Array.isArray(mod.inserted_keys) ? mod.inserted_keys : [];
        let replaced_keys = mod.replaced_keys || new Set();

        let special_by_idx = new Map();
        for (let dk of deleted_keys) {
          let idx = target_idx_by_key.get(dk);
          if (idx !== undefined) special_by_idx.set(idx, { action: "delete", key: dk });
        }
        for (let rk of replaced_keys) {
          if (deleted_keys.has(rk)) continue;
          let idx = target_idx_by_key.get(rk);
          if (idx !== undefined) special_by_idx.set(idx, { action: "replace", key: rk });
        }

        fs.mkdirSync(path.dirname(tmp_path), { recursive: true });
        let tmp_fd = fs.openSync(tmp_path, "w");
        let hasher = crypto.createHash("sha256");
        let bytes_written = 0;
        let emitted = 0;

        try {
          bytes_written += this.writeBufferSync(tmp_fd, Buffer.from("[", "utf8"), hasher);

          let idx = 0;
          while (idx < starts.length) {
            if (!special_by_idx.has(idx)) {
              let run_start = idx;
              while (idx + 1 < starts.length && !special_by_idx.has(idx + 1) && starts[idx + 1] > ends[idx]) {
                idx++;
              }
              let run_end = idx;
              if (emitted > 0) bytes_written += this.writeBufferSync(tmp_fd, Buffer.from(",", "utf8"), hasher);
              bytes_written += await this.copyRangeAsync(src_fd, tmp_fd, starts[run_start], ends[run_end], read_buf, hasher);
              emitted += (run_end - run_start + 1);
              idx++;
            } else {
              let sp = special_by_idx.get(idx);
              if (sp.action === "replace") {
                if (emitted > 0) bytes_written += this.writeBufferSync(tmp_fd, Buffer.from(",", "utf8"), hasher);
                let out_elem = Buffer.from(JSON.stringify(extracted[sp.key]), "utf8");
                bytes_written += this.writeBufferSync(tmp_fd, out_elem, hasher);
                emitted++;
              }
              idx++;
            }
          }

          for (let i = 0; i < inserted_keys.length; i++) {
            let ik = inserted_keys[i];
            if (deleted_keys.has(ik)) continue;
            if (emitted > 0) bytes_written += this.writeBufferSync(tmp_fd, Buffer.from(",", "utf8"), hasher);
            let ins_elem = Buffer.from(JSON.stringify(extracted[ik]), "utf8");
            bytes_written += this.writeBufferSync(tmp_fd, ins_elem, hasher);
            emitted++;
          }

          bytes_written += this.writeBufferSync(tmp_fd, Buffer.from("]", "utf8"), hasher);
          fs.closeSync(tmp_fd);
          tmp_fd = -1;

          return {
            dirty: true,
            new_bytes: bytes_written,
            new_count: emitted,
            old_bytes: old_bytes,
            old_count: starts.length,
            sha256: hasher.digest("hex")
          };
        } finally {
          if (tmp_fd >= 0) {
            try { fs.closeSync(tmp_fd); } catch (e) {}
          }
        }
      } finally {
        try { fs.closeSync(src_fd); } catch (e) {}
      }
    },

    /**
     * Auto-detects JSON Array vs JSON Object shard layout and dispatches to the streaming patcher.
     * @alias reconciler_stream_patcher.patchJsonShardAuto
     *
     * @param {string} arg0_src_path
     * @param {string} arg1_tmp_path
     * @param {Set<string>} arg2_target_keys
     * @param {Function} arg3_mutate_fn
     *
     * @returns {Promise<Object>}
     */
    async patchJsonShardAuto (arg0_src_path, arg1_tmp_path, arg2_target_keys, arg3_mutate_fn) {
      let head_buf = Buffer.allocUnsafe(256);
      let fd = fs.openSync(arg0_src_path, "r");
      let first_char = "{";
      try {
        let n_read = fs.readSync(fd, head_buf, 0, head_buf.length, 0);
        for (let i = 0; i < n_read; i++) {
          if (head_buf[i] > 0x20) {
            first_char = String.fromCharCode(head_buf[i]);
            break;
          }
        }
      } finally {
        fs.closeSync(fd);
      }

      if (first_char === "[") {
        return this.patchJsonArrayFile(arg0_src_path, arg1_tmp_path, arg2_target_keys, arg3_mutate_fn);
      }
      return this.patchJsonObjectFile(arg0_src_path, arg1_tmp_path, arg2_target_keys, arg3_mutate_fn);
    }
  };

  if (require.main !== module) {
    module.exports = { reconciler_stream_patcher: reconciler_stream_patcher };
  }
}
