// Generic Native GeoPNG C++20 AVX2 Accelerator + Win32 Compute Governance DLL
// Pure C++20 + Win32 API (zero OpenMP / zero spin-wait / BelowNormal static thread pool).
// Compiled with MSVC x64: cl /nologo /O2 /arch:AVX2 /GL /EHsc /std:c++20 /LD geopng_accel.cpp /link /LTCG /OUT:geopng_accel.dll

#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <cstdint>
#include <cmath>
#include <cstring>
#include <algorithm>
#include <condition_variable>
#include <functional>
#include <limits>
#include <mutex>
#include <thread>
#include <vector>

// ============================================================================
// 1. Lightweight BelowNormal Static Thread Pool (Zero Idle Spin / Zero Stutter)
// ============================================================================

namespace {

class BelowNormalThreadPool {
public:
  BelowNormalThreadPool() = default;

  ~BelowNormalThreadPool() {
    shutdown();
  }

  void ensure_started(int requested_threads) {
    std::lock_guard<std::mutex> lock(init_mtx_);
    int target = std::max(1, std::min(16, requested_threads));
    if (started_ && num_workers_ == target) return;
    if (started_) shutdown_unlocked();

    stop_ = false;
    num_workers_ = target;
    workers_.reserve(target);
    for (int t = 0; t < target; t++) {
      workers_.emplace_back([this, t]() {
        // Guarantee background priority so desktop compositor (DWM) & monitors never stutter
        SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
        worker_loop(t);
      });
    }
    started_ = true;
  }

  void shutdown() {
    std::lock_guard<std::mutex> lock(init_mtx_);
    shutdown_unlocked();
  }

  // Executes fn(thread_id, begin_idx, end_idx) across [0, total) using up to max_threads
  void parallel_for(int total, int max_threads, const std::function<void(int, int, int)>& fn) {
    if (total <= 0) return;
    int t_use = std::max(1, std::min(16, max_threads));
    if (t_use == 1 || total < 4096) {
      fn(0, 0, total);
      return;
    }

    ensure_started(t_use);

    std::lock_guard<std::mutex> exec_lock(exec_mtx_);
    int active = std::min(num_workers_, t_use);
    {
      std::lock_guard<std::mutex> qlock(queue_mtx_);
      current_fn_ = &fn;
      current_total_ = total;
      current_active_ = active;
      completed_workers_ = 0;
      ++generation_;
    }
    cv_start_.notify_all();

    std::unique_lock<std::mutex> qlock(queue_mtx_);
    cv_done_.wait(qlock, [this, active]() { return completed_workers_ >= active; });
    current_fn_ = nullptr;
  }

private:
  void shutdown_unlocked() {
    if (!started_) return;
    {
      std::lock_guard<std::mutex> qlock(queue_mtx_);
      stop_ = true;
      ++generation_;
    }
    cv_start_.notify_all();
    for (auto& w : workers_) {
      if (w.joinable()) w.join();
    }
    workers_.clear();
    num_workers_ = 0;
    started_ = false;
  }

  void worker_loop(int tid) {
    uint64_t seen_gen = 0;
    while (true) {
      const std::function<void(int, int, int)>* fn = nullptr;
      int total = 0;
      int active = 0;
      {
        std::unique_lock<std::mutex> qlock(queue_mtx_);
        cv_start_.wait(qlock, [this, seen_gen]() { return stop_ || generation_ != seen_gen; });
        if (stop_) return;
        seen_gen = generation_;
        fn = current_fn_;
        total = current_total_;
        active = current_active_;
      }

      if (fn && tid < active) {
        int chunk = (total + active - 1) / active;
        int start = tid * chunk;
        int end = std::min(total, start + chunk);
        if (start < end) (*fn)(tid, start, end);

        std::lock_guard<std::mutex> qlock(queue_mtx_);
        ++completed_workers_;
        if (completed_workers_ >= active) cv_done_.notify_one();
      }
    }
  }

  std::mutex init_mtx_;
  std::mutex exec_mtx_;
  std::mutex queue_mtx_;
  std::condition_variable cv_start_;
  std::condition_variable cv_done_;
  std::vector<std::thread> workers_;
  const std::function<void(int, int, int)>* current_fn_ = nullptr;
  int current_total_ = 0;
  int current_active_ = 0;
  int completed_workers_ = 0;
  int num_workers_ = 0;
  uint64_t generation_ = 0;
  bool stop_ = false;
  bool started_ = false;
};

static BelowNormalThreadPool g_pool;
static std::mutex g_job_mtx;
static HANDLE g_job_handle = nullptr;

static inline uint32_t bswap32(uint32_t v) {
  return _byteswap_ulong(v);
}

static inline float decode_be_f32(uint32_t raw) {
  if (raw == 0u) return 0.0f;
  uint32_t u = bswap32(raw);
  float f;
  std::memcpy(&f, &u, sizeof(float));
  return std::isfinite(f) ? f : 0.0f;
}

static inline uint32_t encode_be_f32(float v) {
  if (!std::isfinite(v) || v == 0.0f) return 0u;
  uint32_t u;
  std::memcpy(&u, &v, sizeof(uint32_t));
  return bswap32(u);
}

static inline uint32_t encode_be_pos_f32(float v) {
  if (!std::isfinite(v) || v <= 0.0f) return 0u;
  uint32_t u;
  std::memcpy(&u, &v, sizeof(uint32_t));
  return bswap32(u);
}

static inline float decode_fmt(uint32_t raw, uint32_t fmt) {
  if (raw == 0u) return 0.0f;
  if (fmt == 1u) return (float)bswap32(raw);
  if (fmt == 2u) {
    float f;
    std::memcpy(&f, &raw, sizeof(float));
    return std::isfinite(f) ? f : 0.0f;
  }
  return decode_be_f32(raw);
}

} // anonymous namespace

// ============================================================================
// 2. Win32 Process Governance & Job Object (Zero Orphaned Processes)
// ============================================================================

extern "C" {

__declspec(dllexport) int geopng_init_job_object() {
  std::lock_guard<std::mutex> lock(g_job_mtx);
  if (g_job_handle != nullptr) return 1;

  HANDLE hJob = CreateJobObjectW(nullptr, nullptr);
  if (!hJob) return 0;

  JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
  jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli))) {
    CloseHandle(hJob);
    return 0;
  }
  g_job_handle = hJob;
  return 1;
}

__declspec(dllexport) int geopng_assign_pid_to_job(uint32_t pid) {
  std::lock_guard<std::mutex> lock(g_job_mtx);
  if (g_job_handle == nullptr) {
    HANDLE hJob = CreateJobObjectW(nullptr, nullptr);
    if (!hJob) return 0;
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
    jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli))) {
      CloseHandle(hJob);
      return 0;
    }
    g_job_handle = hJob;
  }

  HANDLE hProc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, FALSE, (DWORD)pid);
  if (!hProc) return 0;
  BOOL ok = AssignProcessToJobObject(g_job_handle, hProc);
  CloseHandle(hProc);
  return ok ? 1 : 0;
}

__declspec(dllexport) int geopng_set_process_below_normal() {
  BOOL ok = SetPriorityClass(GetCurrentProcess(), BELOW_NORMAL_PRIORITY_CLASS);
  return ok ? 1 : 0;
}

__declspec(dllexport) void geopng_shutdown() {
  g_pool.shutdown();
  std::lock_guard<std::mutex> jlock(g_job_mtx);
  if (g_job_handle != nullptr) {
    CloseHandle(g_job_handle);
    g_job_handle = nullptr;
  }
}

// ============================================================================
// 3. Fast Esri ASCII (.asc) Parser
// ============================================================================

__declspec(dllexport) int geopng_parse_asc_grid(const char* buf, size_t len, float* out, int total_pixels) {
  if (!buf || !out || total_pixels <= 0) return 0;
  size_t pos = 0;
  int tok = 0;
  while (pos < len && tok < 12) {
    while (pos < len && (unsigned char)buf[pos] <= 32) pos++;
    while (pos < len && (unsigned char)buf[pos] > 32) pos++;
    tok++;
  }
  int idx = 0;
  while (pos < len && idx < total_pixels) {
    while (pos < len && (unsigned char)buf[pos] <= 32) pos++;
    if (pos >= len) break;
    bool neg = false;
    if (buf[pos] == '-') { neg = true; pos++; }
    else if (buf[pos] == '+') { pos++; }
    double val = 0.0;
    while (pos < len && buf[pos] >= '0' && buf[pos] <= '9') {
      val = val * 10.0 + (buf[pos] - '0');
      pos++;
    }
    if (pos < len && buf[pos] == '.') {
      pos++;
      double frac = 0.1;
      while (pos < len && buf[pos] >= '0' && buf[pos] <= '9') {
        val += (buf[pos] - '0') * frac;
        frac *= 0.1;
        pos++;
      }
    }
    if (pos < len && (buf[pos] == 'e' || buf[pos] == 'E')) {
      pos++;
      bool eneg = false;
      if (pos < len && buf[pos] == '-') { eneg = true; pos++; }
      else if (pos < len && buf[pos] == '+') { pos++; }
      int expv = 0;
      while (pos < len && buf[pos] >= '0' && buf[pos] <= '9') {
        expv = expv * 10 + (buf[pos] - '0');
        pos++;
      }
      val *= std::pow(10.0, eneg ? -expv : expv);
    }
    while (pos < len && (unsigned char)buf[pos] > 32) pos++;
    out[idx++] = (float)(neg ? -val : val);
  }
  if (idx < total_pixels) std::memset(out + idx, 0, (size_t)(total_pixels - idx) * sizeof(float));
  return idx;
}

// ============================================================================
// 4. GeoPNG Core BE-RGBA Operations (Bit-Exact, Zero-Alloc, BelowNormal)
// ============================================================================

__declspec(dllexport) double geopng_sum_be_rgba(
  const uint32_t* in_rgba,
  int pixel_count,
  uint32_t fmt,
  int positive_only,
  int num_threads
) {
  if (!in_rgba || pixel_count <= 0) return 0.0;
  int T = std::max(1, std::min(16, num_threads));
  std::vector<double> partials(T, 0.0);

  g_pool.parallel_for(pixel_count, T, [&](int tid, int s, int e) {
    double acc = 0.0;
    for (int i = s; i < e; i++) {
      uint32_t raw = in_rgba[i];
      if (raw == 0u) continue;
      double v = (double)decode_fmt(raw, fmt);
      if (std::isfinite(v) && (positive_only == 0 || v > 0.0)) acc += v;
    }
    partials[tid] = acc;
  });

  double total = 0.0;
  for (int t = 0; t < T; t++) total += partials[t];
  return total;
}

__declspec(dllexport) void geopng_scale_be_f32(
  const uint32_t* in_rgba,
  uint32_t* out_rgba,
  int pixel_count,
  float scalar,
  int num_threads
) {
  if (!in_rgba || !out_rgba || pixel_count <= 0) return;
  int T = std::max(1, std::min(16, num_threads));

  g_pool.parallel_for(pixel_count, T, [&](int, int s, int e) {
    for (int i = s; i < e; i++) {
      uint32_t raw = in_rgba[i];
      if (raw == 0u) { out_rgba[i] = 0u; continue; }
      float v = decode_be_f32(raw);
      out_rgba[i] = (v > 0.0f) ? encode_be_pos_f32(v * scalar) : 0u;
    }
  });
}

__declspec(dllexport) void geopng_threshold_clamp_be_f32(
  const uint32_t* in_rgba,
  uint32_t* out_rgba,
  int pixel_count,
  float min_val,
  int num_threads
) {
  if (!in_rgba || !out_rgba || pixel_count <= 0) return;
  int T = std::max(1, std::min(16, num_threads));

  g_pool.parallel_for(pixel_count, T, [&](int, int s, int e) {
    for (int i = s; i < e; i++) {
      uint32_t raw = in_rgba[i];
      if (raw == 0u) { out_rgba[i] = 0u; continue; }
      float v = decode_be_f32(raw);
      out_rgba[i] = (v >= min_val) ? encode_be_pos_f32(v) : 0u;
    }
  });
}

__declspec(dllexport) void geopng_convert_f32_to_u32_be_rgba(
  const uint32_t* in_rgba,
  uint32_t* out_rgba,
  int pixel_count,
  uint32_t mode,
  int num_threads
) {
  if (!in_rgba || !out_rgba || pixel_count <= 0) return;
  int T = std::max(1, std::min(16, num_threads));

  g_pool.parallel_for(pixel_count, T, [&](int, int s, int e) {
    for (int i = s; i < e; i++) {
      uint32_t raw = in_rgba[i];
      if (raw == 0u) { out_rgba[i] = 0u; continue; }
      float v = decode_be_f32(raw);
      if (v <= 0.0f) { out_rgba[i] = 0u; continue; }
      double d = (mode == 0u) ? std::ceil((double)v) : std::floor((double)v + 0.5);
      uint32_t u = (d >= 4294967295.0) ? 4294967295u : (uint32_t)d;
      out_rgba[i] = bswap32(u);
    }
  });
}

__declspec(dllexport) void geopng_binary_op_be_rgba(
  const uint32_t* buf_a,
  const uint32_t* buf_b,
  uint32_t* buf_out,
  int pixel_count,
  uint32_t op_code,
  uint32_t fmt_a,
  uint32_t fmt_b,
  float param0,
  float param1,
  float param2,
  float param3,
  int num_threads
) {
  if (!buf_a || !buf_b || !buf_out || pixel_count <= 0) return;
  int T = std::max(1, std::min(16, num_threads));

  g_pool.parallel_for(pixel_count, T, [&](int, int s, int e) {
    if (op_code == 9u && fmt_a == 0u && fmt_b == 1u) {
      // Hot path: generic div_threshold (a_f32_be / b_u32_be where a >= min_a && b > min_b)
      for (int i = s; i < e; i++) {
        uint32_t ra = buf_a[i];
        uint32_t rb = buf_b[i];
        if (ra == 0u || rb == 0u) { buf_out[i] = 0u; continue; }
        float a = decode_be_f32(ra);
        float b = (float)bswap32(rb);
        if (a >= param0 && b > param1) {
          float q = a / b;
          buf_out[i] = encode_be_pos_f32(q);
        } else {
          buf_out[i] = 0u;
        }
      }
      return;
    }
    if (op_code == 9u && fmt_a == 0u && fmt_b == 0u) {
      // Hot path: generic div_threshold (a_f32_be / b_f32_be where a >= min_a && b > min_b)
      for (int i = s; i < e; i++) {
        uint32_t ra = buf_a[i];
        uint32_t rb = buf_b[i];
        if (ra == 0u || rb == 0u) { buf_out[i] = 0u; continue; }
        float a = decode_be_f32(ra);
        float b = decode_be_f32(rb);
        if (a >= param0 && b > param1) {
          float q = a / b;
          buf_out[i] = encode_be_pos_f32(q);
        } else {
          buf_out[i] = 0u;
        }
      }
      return;
    }

    for (int i = s; i < e; i++) {
      uint32_t ra = buf_a[i];
      uint32_t rb = buf_b[i];
      if ((ra | rb) == 0u) { buf_out[i] = 0u; continue; }
      float a = decode_fmt(ra, fmt_a);
      float b = decode_fmt(rb, fmt_b);
      float res = 0.0f;
      if (op_code == 0u) {
        res = a + b;
      } else if (op_code == 1u) {
        res = a - b;
      } else if (op_code == 2u) {
        res = (a > b) ? (a - b) : 0.0f;
      } else if (op_code == 3u) {
        if (a > 0.0f && b > 0.0f) {
          float p = a * b;
          res = (std::isfinite(p) && p < 3.4028234e38f) ? p : 0.0f;
        }
      } else if (op_code == 4u) {
        if (a > 0.0f && b >= param0) {
          float q = a / b;
          if (std::isfinite(q)) {
            if (param2 > 0.0f && q > param2 && param3 > 0.0f)
              q = param2 + param3 * std::log(1.0f + ((q - param2) / param3));
            if (q > param1) q = param1;
            res = (std::isfinite(q) && q < 3.4028234e38f) ? q : 0.0f;
          }
        }
      } else if (op_code == 5u) {
        res = (b > 0.0f) ? b : a;
      } else if (op_code == 6u) {
        res = (a - b) * param0;
      } else if (op_code == 7u) {
        res = (1.0f - param0) * a + param0 * b;
      } else if (op_code == 8u) {
        res = (a > 1e-4f && b > 1e-4f) ?
          std::exp((1.0f - param0) * std::log(a) + param0 * std::log(b)) :
          ((1.0f - param0) * a + param0 * b);
      } else if (op_code == 9u) {
        if (a >= param0 && b > param1) {
          float q = a / b;
          res = std::isfinite(q) ? q : 0.0f;
        }
      }
      buf_out[i] = encode_be_f32(res);
    }
  });
}

__declspec(dllexport) void geopng_regional_sum_be_rgba(
  const uint32_t* in_rgba,
  const int32_t* region_ids,
  double* out_sums,
  int pixel_count,
  int num_regions,
  int positive_only,
  int num_threads
) {
  if (!in_rgba || !region_ids || !out_sums || pixel_count <= 0 || num_regions <= 0) return;
  int T = std::max(1, std::min(16, num_threads));
  std::vector<double> t_sums((size_t)T * (size_t)num_regions, 0.0);

  g_pool.parallel_for(pixel_count, T, [&](int tid, int s, int e) {
    double* ls = &t_sums[(size_t)tid * (size_t)num_regions];
    for (int i = s; i < e; i++) {
      uint32_t raw = in_rgba[i];
      if (raw == 0u) continue;
      int r = region_ids[i];
      if (r < 0 || r >= num_regions) continue;
      float fv = decode_be_f32(raw);
      if (positive_only == 0 || fv > 0.0f) ls[r] += (double)fv;
    }
  });

  for (int r = 0; r < num_regions; r++) {
    double acc = 0.0;
    for (int t = 0; t < T; t++) acc += t_sums[(size_t)t * (size_t)num_regions + (size_t)r];
    out_sums[r] = acc;
  }
}

__declspec(dllexport) void geopng_regional_scale_be_rgba(
  const uint32_t* in_rgba,
  const int32_t* region_ids,
  const float* region_scalars,
  uint32_t* out_rgba,
  int pixel_count,
  int num_regions,
  float fallback_scalar,
  int num_threads
) {
  if (!in_rgba || !region_ids || !region_scalars || !out_rgba || pixel_count <= 0) return;
  int T = std::max(1, std::min(16, num_threads));

  g_pool.parallel_for(pixel_count, T, [&](int, int s, int e) {
    for (int i = s; i < e; i++) {
      uint32_t raw = in_rgba[i];
      if (raw == 0u) { out_rgba[i] = 0u; continue; }
      float v = decode_be_f32(raw);
      if (v <= 0.0f) { out_rgba[i] = 0u; continue; }
      int rid = region_ids[i];
      float sc = (rid >= 0 && rid < num_regions) ? region_scalars[rid] : fallback_scalar;
      out_rgba[i] = encode_be_pos_f32(v * sc);
    }
  });
}

// Fast 5x5 fringe expansion on compact Int32Array mask IDs
__declspec(dllexport) void geopng_expand_mask_fringe_i32(
  int32_t* id_grid,
  const uint8_t* src_mask,
  const uint8_t* raw_land_mask,
  int width,
  int height,
  int num_threads
) {
  if (!id_grid || !src_mask || width <= 0 || height <= 0) return;
  int T = std::max(1, std::min(16, num_threads));

  int blocks_x = (width + 63) >> 6;
  std::vector<uint8_t> blk_occ((size_t)height * (size_t)blocks_x, 0);

  g_pool.parallel_for(height, T, [&](int, int row_s, int row_e) {
    for (int y = row_s; y < row_e; y++) {
      const uint8_t* mrow = src_mask + (size_t)y * (size_t)width;
      uint8_t* orow = blk_occ.data() + (size_t)y * (size_t)blocks_x;
      for (int bx = 0; bx < blocks_x; bx++) {
        int x0 = bx << 6;
        int x1 = std::min(width, x0 + 64);
        uint8_t any = 0;
        for (int x = x0; x < x1; x++) {
          if (mrow[x] != 0) { any = 1; break; }
        }
        orow[bx] = any;
      }
    }
  });

  g_pool.parallel_for(height, T, [&](int, int row_s, int row_e) {
    for (int y = row_s; y < row_e; y++) {
      int y_min = std::max(0, y - 2);
      int y_max = std::min(height - 1, y + 2);
      int row_off = y * width;

      for (int bx = 0; bx < blocks_x; bx++) {
        int bx_l = (bx == 0) ? (blocks_x - 1) : (bx - 1);
        int bx_r = (bx + 1 == blocks_x) ? 0 : (bx + 1);
        uint8_t near_any = 0;
        for (int ny = y_min; ny <= y_max && !near_any; ny++) {
          const uint8_t* orow = blk_occ.data() + (size_t)ny * (size_t)blocks_x;
          if (orow[bx] | orow[bx_l] | orow[bx_r]) near_any = 1;
        }
        if (!near_any) continue;

        int x0 = bx << 6;
        int x1 = std::min(width, x0 + 64);
        for (int x = x0; x < x1; x++) {
          int idx = row_off + x;
          if (src_mask[idx] != 0) continue;
          if (raw_land_mask && raw_land_mask[idx] != 0) continue;

          int best_d2 = 255;
          int32_t best_id = id_grid[idx];
          for (int dy = -2; dy <= 2; dy++) {
            int ny = y + dy;
            if (ny < 0 || ny >= height) continue;
            int n_row = ny * width;
            int dy2 = dy * dy;
            for (int dx = -2; dx <= 2; dx++) {
              if (dy == 0 && dx == 0) continue;
              int d2 = dy2 + dx * dx;
              if (d2 >= best_d2) continue;
              int nx = x + dx;
              if (nx < 0) nx += width;
              else if (nx >= width) nx -= width;
              int n_idx = n_row + nx;
              if (src_mask[n_idx] != 0) {
                best_d2 = d2;
                best_id = id_grid[n_idx];
              }
            }
          }
          if (best_d2 < 255) id_grid[idx] = best_id;
        }
      }
    }
  });
}

// ============================================================================
// 5. Fast BE-RGBA Float32 <-> TypedArray Codecs & Multinomial Logit Ensemble
// ============================================================================

__declspec(dllexport) void geopng_decode_be_f32_to_f32(
  const uint32_t* in_rgba,
  float* out_f32,
  int pixel_count,
  int num_threads
) {
  if (!in_rgba || !out_f32 || pixel_count <= 0) return;
  int T = std::max(1, std::min(16, num_threads));

  g_pool.parallel_for(pixel_count, T, [&](int, int s, int e) {
    for (int i = s; i < e; i++) {
      uint32_t raw = in_rgba[i];
      out_f32[i] = (raw == 0u) ? 0.0f : decode_be_f32(raw);
    }
  });
}

__declspec(dllexport) void geopng_decode_be_f32_to_f64(
  const uint32_t* in_rgba,
  double* out_f64,
  int pixel_count,
  int num_threads
) {
  if (!in_rgba || !out_f64 || pixel_count <= 0) return;
  int T = std::max(1, std::min(16, num_threads));

  g_pool.parallel_for(pixel_count, T, [&](int, int s, int e) {
    for (int i = s; i < e; i++) {
      uint32_t raw = in_rgba[i];
      out_f64[i] = (raw == 0u) ? 0.0 : (double)decode_be_f32(raw);
    }
  });
}

__declspec(dllexport) void geopng_encode_f32_to_be_rgba(
  const float* in_f32,
  uint32_t* out_rgba,
  int pixel_count,
  int num_threads
) {
  if (!in_f32 || !out_rgba || pixel_count <= 0) return;
  int T = std::max(1, std::min(16, num_threads));

  g_pool.parallel_for(pixel_count, T, [&](int, int s, int e) {
    for (int i = s; i < e; i++) {
      out_rgba[i] = encode_be_f32(in_f32[i]);
    }
  });
}

__declspec(dllexport) void geopng_mnl_ensemble_predict(
  const float* X_soa,
  const float* W_flat,
  const float* B_flat,
  const float* model_weights,
  const int32_t* target_indices,
  float* out_soa,
  int tile_n,
  int num_models,
  int num_classes,
  int num_features,
  int num_targets,
  int output_mode,
  int num_threads
) {
  if (!X_soa || !W_flat || !B_flat || !model_weights || !out_soa) return;
  if (tile_n <= 0 || num_models <= 0 || num_classes <= 0 || num_features <= 0) return;
  int T = std::max(1, std::min(16, num_threads));

  g_pool.parallel_for(tile_n, T, [&](int, int s, int e) {
    std::vector<float> x_loc((size_t)num_features);
    std::vector<float> probs((size_t)num_classes);
    std::vector<float> logits((size_t)num_classes);
    std::vector<float> exps((size_t)num_classes);

    for (int p = s; p < e; p++) {
      for (int k = 0; k < num_features; k++) {
        x_loc[k] = X_soa[(size_t)k * (size_t)tile_n + (size_t)p];
      }
      std::fill(probs.begin(), probs.end(), 0.0f);

      for (int m = 0; m < num_models; m++) {
        float w_m = model_weights[m];
        if (w_m == 0.0f) continue;

        float max_l = -std::numeric_limits<float>::infinity();
        const float* b_ptr = B_flat + (size_t)m * (size_t)num_classes;
        const float* w_model_ptr = W_flat + (size_t)m * (size_t)num_classes * (size_t)num_features;

        for (int c = 0; c < num_classes; c++) {
          const float* w_row = w_model_ptr + (size_t)c * (size_t)num_features;
          float sum = b_ptr[c];
          for (int k = 0; k < num_features; k++) {
            sum += x_loc[k] * w_row[k];
          }
          logits[c] = sum;
          if (sum > max_l) max_l = sum;
        }

        float sum_exp = 0.0f;
        for (int c = 0; c < num_classes; c++) {
          float ev = std::exp(logits[c] - max_l);
          exps[c] = ev;
          sum_exp += ev;
        }
        float inv_sum = (sum_exp > 0.0f) ? (w_m / sum_exp) : 0.0f;
        for (int c = 0; c < num_classes; c++) {
          probs[c] += exps[c] * inv_sum;
        }
      }

      if (output_mode == 0) {
        int argmax_c = 0;
        float max_p = -1.0f;
        for (int c = 0; c < num_classes; c++) {
          if (probs[c] > max_p) {
            max_p = probs[c];
            argmax_c = c;
          }
        }
        out_soa[p] = (float)argmax_c;
      } else if (target_indices) {
        for (int tc = 0; tc < num_targets; tc++) {
          int c_idx = target_indices[tc];
          out_soa[(size_t)tc * (size_t)tile_n + (size_t)p] =
            (c_idx >= 0 && c_idx < num_classes) ? probs[c_idx] : 0.0f;
        }
      }
    }
  });
}

} // extern "C"
