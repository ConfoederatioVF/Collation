//Import modules
let path = require("node:path");

let SVEA_ROOT = path.resolve(__dirname, "../../..");
if (typeof global !== "undefined") {
  if (!global.global) global.global = global;
  if (!global.ve) global.ve = {};
}
require(path.join(SVEA_ROOT, "UF/js/date/date_basic.js"));
require(path.join(SVEA_ROOT, "UF/js/date/date_conversion.js"));

//Initialise constants
let DAY_MINUTES = 1440;

//Initialise functions
{
  let uf_time = {
    /**
     * Converts `(year, month, day, hour, minute)` to a UF minute timestamp matching `UF/js/date/date_basic.js`.
     * @alias uf_time.dateToTs
     *
     * @param {number} arg0_year
     * @param {number} [arg1_month=1]
     * @param {number} [arg2_day=1]
     * @param {number} [arg3_hour=0]
     * @param {number} [arg4_minute=0]
     *
     * @returns {number}
     */
    dateToTs (arg0_year, arg1_month, arg2_day, arg3_hour, arg4_minute) {
      //Convert from parameters
      let day = (arg2_day !== undefined) ? Math.trunc(arg2_day) : 1;
      let hour = (arg3_hour !== undefined) ? Math.trunc(arg3_hour) : 0;
      let minute = (arg4_minute !== undefined) ? Math.trunc(arg4_minute) : 0;
      let month = (arg1_month !== undefined) ? Math.trunc(arg1_month) : 1;
      let year = Math.trunc(arg0_year);

      //Return statement
      return Date.getTimestamp({
        day: day,
        hour: hour,
        minute: minute,
        month: month,
        year: year
      });
    },

    /**
     * Parses OHM/ISO/numeric date strings like `'-0107'`, `'1867-05-29'`, `'1820.1.1'`, `1850` into `[y, m, d]`.
     * @alias uf_time.parseDateStr
     *
     * @param {string|number|null} arg0_str
     * @param {number} [arg1_default_month=1]
     * @param {number} [arg2_default_day=1]
     *
     * @returns {Array<number>|null}
     */
    parseDateStr (arg0_str, arg1_default_month, arg2_default_day) {
      //Convert from parameters
      let def_d = (arg2_default_day !== undefined) ? Math.trunc(arg2_default_day) : 1;
      let def_m = (arg1_default_month !== undefined) ? Math.trunc(arg1_default_month) : 1;
      let raw = arg0_str;

      //Guard clauses
      if (raw === undefined || raw === null) return null;
      if (typeof raw === "number") {
        //Return statement
        return [Math.trunc(raw), def_m, def_d];
      }

      //Declare local instance variables
      let s = String(raw).trim();
      if (!s || ["none", "null", "nan"].includes(s.toLowerCase())) return null;

      //Function body
      let m = /^(-?\d+)[-/](\d{1,2})(?:[-/](\d{1,2}))?/.exec(s);
      if (m) {
        let yr = parseInt(m[1], 10);
        let mo = Math.max(1, Math.min(12, parseInt(m[2], 10)));
        let dy = m[3] ? Math.max(1, Math.min(31, parseInt(m[3], 10))) : def_d;
        //Return statement
        return [yr, mo, dy];
      }
      let m2 = /^(-?\d+)\.(\d{1,2})(?:\.(\d{1,2}))?/.exec(s);
      if (m2) {
        let yr = parseInt(m2[1], 10);
        let mo = Math.max(1, Math.min(12, parseInt(m2[2], 10)));
        let dy = m2[3] ? Math.max(1, Math.min(31, parseInt(m2[3], 10))) : def_d;
        //Return statement
        return [yr, mo, dy];
      }
      let m3 = /^(-?\d{1,5})$/.exec(s);
      if (m3) {
        //Return statement
        return [parseInt(m3[1], 10), def_m, def_d];
      }

      //Return statement
      return null;
    },

    /**
     * Converts a UF minute timestamp back to `[year, month, day, hour, minute]`.
     * @alias uf_time.tsToDate
     *
     * @param {number} arg0_timestamp
     *
     * @returns {Array<number>}
     */
    tsToDate (arg0_timestamp) {
      //Convert from parameters
      let rt = Date.convertTimestampToDate(Math.trunc(arg0_timestamp));

      //Return statement
      return [rt.year, rt.month, rt.day, rt.hour, rt.minute];
    }
  };

  if (typeof global !== "undefined") global.uf_time = uf_time;
  if (typeof module !== "undefined" && module.exports) module.exports = { DAY_MINUTES, uf_time };
}
