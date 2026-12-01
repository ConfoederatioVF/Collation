"""Inspect and download Harvard Dataverse japan_hgis datasets (DVN/MZANN5, DVN/2CVTR0, DVN/IWOK2X)."""
import json
import pathlib
import urllib.request

RAW = pathlib.Path(__file__).resolve().parent / "raw_sources" / "harvard_japan_hgis"
RAW.mkdir(parents=True, exist_ok=True)


def get_json(url):
  req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (SVEA-Viscount-HGIS/1.0)"})
  return json.loads(urllib.request.urlopen(req, timeout=30).read().decode("utf-8"))


def main():
  for doi in ["doi:10.7910/DVN/MZANN5", "doi:10.7910/DVN/2CVTR0", "doi:10.7910/DVN/IWOK2X"]:
    meta = get_json(f"https://dataverse.harvard.edu/api/datasets/:persistentId/?persistentId={doi}")
    d = meta.get("data", {})
    lv = d.get("latestVersion", {})
    title = ""
    for f in lv.get("metadataBlocks", {}).get("citation", {}).get("fields", []):
      if f.get("typeName") == "title":
        title = f.get("value")
    print(f"=== {doi}: {title} ===")
    for fi in lv.get("files", []):
      df = fi.get("dataFile", {})
      fid = df.get("id")
      fn = df.get("filename")
      sz = df.get("filesize")
      print(f"  file_id={fid} name={fn} size={sz}")
      out_p = RAW / f"{doi.split('/')[-1]}_{fn}"
      if not out_p.exists() and sz and sz < 50_000_000:
        url = f"https://dataverse.harvard.edu/api/access/datafile/{fid}"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        out_p.write_bytes(urllib.request.urlopen(req, timeout=60).read())
        print(f"    -> downloaded {out_p.name}")


if __name__ == "__main__":
  main()
