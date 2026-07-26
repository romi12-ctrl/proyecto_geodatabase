#!/usr/bin/env python3
"""
Convierte capas de un GeoPackage (EPSG:32717 - UTM 17S) a GeoJSON (EPSG:4326)
sin depender de GDAL/pyproj (no hay acceso a red en este entorno).
Implementa:
  - Parser del header binario GeoPackage (GP...) + WKB estándar (ISO/OGC)
  - Conversión inversa UTM -> lat/lon (fórmulas de Snyder, elipsoide WGS84)
"""
import sqlite3
import struct
import json
import math
import os

# ---------------------------------------------------------------------------
# 1) Conversión UTM (zona 17S, EPSG:32717) -> WGS84 lat/lon
# ---------------------------------------------------------------------------
A = 6378137.0          # semieje mayor WGS84
F = 1 / 298.257223563  # achatamiento
E2 = F * (2 - F)
E4 = E2 * E2
E6 = E2 * E2 * E2
K0 = 0.9996
LON0 = math.radians(-81.0)  # meridiano central zona 17
FALSE_EASTING = 500000.0
FALSE_NORTHING = 10000000.0  # hemisferio sur

E1 = (1 - math.sqrt(1 - E2)) / (1 + math.sqrt(1 - E2))

def utm_to_latlon(easting, northing):
    x = easting - FALSE_EASTING
    y = northing - FALSE_NORTHING  # negativo -> hemisferio sur

    M = y / K0
    mu = M / (A * (1 - E2/4 - 3*E4/64 - 5*E6/256))

    phi1 = (mu
            + (3*E1/2 - 27*E1**3/32) * math.sin(2*mu)
            + (21*E1**2/16 - 55*E1**4/32) * math.sin(4*mu)
            + (151*E1**3/96) * math.sin(6*mu)
            + (1097*E1**4/512) * math.sin(8*mu))

    sin_phi1 = math.sin(phi1)
    cos_phi1 = math.cos(phi1)
    tan_phi1 = math.tan(phi1)

    e_p2 = E2 / (1 - E2)
    C1 = e_p2 * cos_phi1**2
    T1 = tan_phi1**2
    N1 = A / math.sqrt(1 - E2 * sin_phi1**2)
    R1 = A * (1 - E2) / (1 - E2 * sin_phi1**2)**1.5
    D = x / (N1 * K0)

    lat = phi1 - (N1 * tan_phi1 / R1) * (
        D**2/2
        - (5 + 3*T1 + 10*C1 - 4*C1**2 - 9*e_p2) * D**4/24
        + (61 + 90*T1 + 298*C1 + 45*T1**2 - 252*e_p2 - 3*C1**2) * D**6/720
    )

    lon = LON0 + (
        D
        - (1 + 2*T1 + C1) * D**3/6
        + (5 - 2*C1 + 28*T1 - 3*C1**2 + 8*e_p2 + 24*T1**2) * D**5/120
    ) / cos_phi1

    return math.degrees(lon), math.degrees(lat)

# ---------------------------------------------------------------------------
# 2) Parser de geometría GeoPackage (header) + WKB
# ---------------------------------------------------------------------------
def parse_gpkg_geom(blob):
    if blob is None:
        return None
    if blob[0:2] != b'GP':
        raise ValueError("No es un blob GeoPackage válido")
    flags = blob[3]
    envelope_indicator = (flags >> 1) & 0x07
    envelope_sizes = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}
    env_len = envelope_sizes[envelope_indicator]
    header_len = 8 + env_len
    wkb = blob[header_len:]
    geom, _ = parse_wkb(wkb, 0)
    return geom

def parse_wkb(buf, offset):
    byte_order = buf[offset]; offset += 1
    endian = '<' if byte_order == 1 else '>'
    geom_type_raw = struct.unpack_from(endian + 'I', buf, offset)[0]; offset += 4
    geom_type = geom_type_raw % 1000  # descarta flags Z/M/ZM si los hubiera

    if geom_type == 1:  # Point
        x, y = struct.unpack_from(endian + '2d', buf, offset); offset += 16
        return {"type": "Point", "coordinates": list(utm_to_latlon(x, y))}, offset

    elif geom_type == 2:  # LineString
        n = struct.unpack_from(endian + 'I', buf, offset)[0]; offset += 4
        coords = []
        for _ in range(n):
            x, y = struct.unpack_from(endian + '2d', buf, offset); offset += 16
            coords.append(list(utm_to_latlon(x, y)))
        return {"type": "LineString", "coordinates": coords}, offset

    elif geom_type == 3:  # Polygon
        n_rings = struct.unpack_from(endian + 'I', buf, offset)[0]; offset += 4
        rings = []
        for _ in range(n_rings):
            n_pts = struct.unpack_from(endian + 'I', buf, offset)[0]; offset += 4
            ring = []
            for _ in range(n_pts):
                x, y = struct.unpack_from(endian + '2d', buf, offset); offset += 16
                ring.append(list(utm_to_latlon(x, y)))
            rings.append(ring)
        return {"type": "Polygon", "coordinates": rings}, offset

    elif geom_type == 4:  # MultiPoint
        n = struct.unpack_from(endian + 'I', buf, offset)[0]; offset += 4
        pts = []
        for _ in range(n):
            sub, offset = parse_wkb(buf, offset)
            pts.append(sub["coordinates"])
        return {"type": "MultiPoint", "coordinates": pts}, offset

    elif geom_type == 5:  # MultiLineString
        n = struct.unpack_from(endian + 'I', buf, offset)[0]; offset += 4
        lines = []
        for _ in range(n):
            sub, offset = parse_wkb(buf, offset)
            lines.append(sub["coordinates"])
        return {"type": "MultiLineString", "coordinates": lines}, offset

    elif geom_type == 6:  # MultiPolygon
        n = struct.unpack_from(endian + 'I', buf, offset)[0]; offset += 4
        polys = []
        for _ in range(n):
            sub, offset = parse_wkb(buf, offset)
            polys.append(sub["coordinates"])
        return {"type": "MultiPolygon", "coordinates": polys}, offset

    else:
        raise ValueError(f"Tipo de geometría WKB no soportado: {geom_type}")

# ---------------------------------------------------------------------------
# 3) Exportar cada tabla del GeoPackage a GeoJSON
# ---------------------------------------------------------------------------
def export_layer(con, table, geom_col, out_path):
    cur = con.cursor()
    cur.execute(f"PRAGMA table_info({table})")
    cols = [r[1] for r in cur.fetchall()]
    prop_cols = [c for c in cols if c not in (geom_col, 'fid')]

    cur.execute(f'SELECT fid, {geom_col}, {", ".join(prop_cols) if prop_cols else "NULL"} FROM {table}')
    features = []
    for row in cur.fetchall():
        fid = row[0]
        blob = row[1]
        props_vals = row[2:]
        geom = parse_gpkg_geom(blob)
        if geom is None:
            continue
        props = dict(zip(prop_cols, props_vals))
        features.append({
            "type": "Feature",
            "id": fid,
            "properties": props,
            "geometry": geom
        })

    fc = {"type": "FeatureCollection", "name": table, "features": features}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(fc, f, ensure_ascii=False)
    print(f"{table}: {len(features)} features -> {out_path}")
    return len(features)

def main():
    gpkg_path = "/home/claude/work/machala_geodata.gpkg"
    out_dir = "/home/claude/work/geojson"
    os.makedirs(out_dir, exist_ok=True)

    con = sqlite3.connect(f"file:{gpkg_path}?mode=ro", uri=True)

    layers = [
        ("lotes_urbanos", "geometry"),
        ("red_vial", "geometry"),
        ("hidrografia", "geometry"),
        ("equipamientos", "geometry"),
        ("areas_verdes", "geometry"),
        ("buffer_600m", "geom"),
        ("buffer_300m", "geom"),
    ]

    for table, geom_col in layers:
        out_path = os.path.join(out_dir, f"{table}.geojson")
        export_layer(con, table, geom_col, out_path)

    # Tabla de solo atributos (estadísticas), exportar como JSON simple
    cur = con.cursor()
    cur.execute('SELECT uso, "count", "unique", "min", "max", "range", "sum", "mean", "median", stddev, minority, majority, q1, q3, iqr FROM estadisticas_uso_suelo')
    rows = cur.fetchall()
    cols = ["uso","count","unique","min","max","range","sum","mean","median","stddev","minority","majority","q1","q3","iqr"]
    stats = [dict(zip(cols, r)) for r in rows]
    with open(os.path.join(out_dir, "estadisticas_uso_suelo.json"), "w", encoding="utf-8") as f:
        json.dump(stats, f, ensure_ascii=False, indent=2)
    print(f"estadisticas_uso_suelo: {len(stats)} filas -> estadisticas_uso_suelo.json")

if __name__ == "__main__":
    main()
