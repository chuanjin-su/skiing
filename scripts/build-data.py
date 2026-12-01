#!/usr/bin/env python3
"""Convert Slopes exports into the public data files used by the static atlas."""

import argparse
import csv
import io
import json
import math
import re
from bisect import bisect_left
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
CELL_METERS = 12.5
METERS_PER_DEGREE = 111_320
DATE_FORMAT = "%Y-%m-%d %H:%M:%S %z"
RESORT_LABELS = {
    "a06ce1ca-1263-11e3-8c6b-c42c031157e6": {
        "name": "Mammoth Mountain", "region": "California", "bearing": 171, "labelSide": "below"
    },
    "a06d2107-1263-11e3-a3ab-c42c031157e6": {
        "name": "Winter Park", "region": "Colorado", "bearing": 245, "labelSide": "below"
    },
    "a06d1866-1263-11e3-8655-c42c031157e6": {
        "name": "Steamboat", "region": "Colorado", "bearing": 147, "labelSide": "above"
    },
    "a06cddc2-1263-11e3-a68d-c42c031157e6": {
        "name": "June Mountain", "region": "California", "bearing": 179, "labelSide": "above"
    },
}


def parse_time(value):
    return datetime.strptime(value, DATE_FORMAT)


def read_points(archive):
    points = []
    with archive.open("GPS.csv") as file:
        for row in csv.reader(io.TextIOWrapper(file, encoding="utf-8-sig")):
            if not row:
                continue
            timestamp, lat, lon = map(float, row[:3])
            if math.isfinite(timestamp) and -90 < lat < 90 and -180 < lon < 180:
                points.append((timestamp, lon, lat))
    return sorted(points)


def action_points(points, timestamps, action):
    start = bisect_left(timestamps, parse_time(action["start"]).timestamp())
    # Slopes' action boundaries have whole-second precision.
    end = bisect_left(timestamps, parse_time(action["end"]).timestamp() + 1)
    return points[start:end]


def run_cells(points, origin):
    """Return each grid cell crossed by this run once, independent of GPS sample rate."""
    origin_lon, origin_lat, x_scale = origin
    cells = set()
    for (previous_time, previous_lon, previous_lat), (time, lon, lat) in zip(points, points[1:]):
        elapsed = time - previous_time
        dx = (lon - previous_lon) * x_scale
        dy = (lat - previous_lat) * METERS_PER_DEGREE
        distance = math.hypot(dx, dy)
        if not 0 < elapsed <= 30 or distance > 65 * elapsed:
            continue

        x = (previous_lon - origin_lon) * x_scale
        y = (previous_lat - origin_lat) * METERS_PER_DEGREE
        steps = max(1, math.ceil(distance / (CELL_METERS / 4)))
        for step in range(steps + 1):
            progress = step / steps
            cells.add((
                math.floor((x + dx * progress) / CELL_METERS),
                math.floor((y + dy * progress) / CELL_METERS),
            ))
    return cells


def distance_m(a, b, x_scale):
    return math.hypot((a[0] - b[0]) * x_scale, (a[1] - b[1]) * METERS_PER_DEGREE)


def simplify_route(points, x_scale, tolerance=12):
    """Retain bends farther than tolerance meters from a straight line."""
    start, end = points[0], points[-1]
    dx = (end[0] - start[0]) * x_scale
    dy = (end[1] - start[1]) * METERS_PER_DEGREE
    length_squared = dx * dx + dy * dy
    farthest = 0
    split = 0
    for index, (lon, lat) in enumerate(points[1:-1], start=1):
        x = (lon - start[0]) * x_scale
        y = (lat - start[1]) * METERS_PER_DEGREE
        fraction = max(0, min(1, (x * dx + y * dy) / length_squared)) if length_squared else 0
        offset = math.hypot(x - fraction * dx, y - fraction * dy)
        if offset > farthest:
            split, farthest = index, offset
    if farthest <= tolerance:
        return [start, end]
    return simplify_route(points[:split + 1], x_scale, tolerance)[:-1] + simplify_route(points[split:], x_scale, tolerance)


def recorded_lift(points, x_scale):
    """Extract the longest continuous lift trace from an action interval."""
    if len(points) < 2:
        return None
    segments = [[points[0][1:]]]
    for previous, point in zip(points, points[1:]):
        # Repeated samples are common in Slopes GPS.csv and do not interrupt a ride.
        if point == previous:
            continue
        elapsed = point[0] - previous[0]
        distance = distance_m(previous[1:], point[1:], x_scale)
        if 0 < elapsed <= 30 and distance <= 24 * elapsed:
            segments[-1].append(point[1:])
        else:
            segments.append([point[1:]])
    route = max(segments, key=lambda line: distance_m(line[0], line[-1], x_scale))
    span = distance_m(route[0], route[-1], x_scale)
    if span < 50:
        return None
    return span, simplify_route(route, x_scale)


def collect_lift_routes(seasons, x_scale):
    """Use the most complete recording for each mapped lift."""
    routes = []
    mapped = {}
    season_lifts = defaultdict(set)
    entries = [(year, track_id, span, line) for year, season in seasons.items()
               for track_id, span, line in season["lifts"]]
    # Resolve identified lifts first so rides with no ID can match their geometry.
    entries.sort(key=lambda entry: (not entry[1], -entry[2]))
    for year, track_id, _, line in entries:
        index = mapped.get(track_id)
        if index is None and not track_id:
            matches = [(distance_m(line[0], route[0], x_scale), distance_m(line[-1], route[-1], x_scale), i)
                       for i, route in enumerate(routes)]
            closest = min((match for match in matches if max(match[:2]) < 85),
                          key=lambda match: sum(match[:2]), default=None)
            if closest:
                index = closest[2]
        if index is None:
            index = len(routes)
            routes.append(line)
            if track_id:
                mapped[track_id] = index
        season_lifts[year].add(index)
    return [[[round(value, 5) for value in point] for point in line] for line in routes], season_lifts


def empty_stats():
    return {"sessions": 0, "runs": 0, "descentM": 0, "distanceM": 0}


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def build(source, output):
    resorts = {}
    seen = set()
    all_dates = set()
    files = sorted(source.glob("*.slopes"))
    if not files:
        raise SystemExit(f"No .slopes files in {source}")

    for path in files:
        try:
            with ZipFile(path) as archive:
                metadata = ElementTree.fromstring(archive.read("Metadata.xml"))
                activity = metadata.attrib
                if activity["identifier"] in seen:
                    continue
                seen.add(activity["identifier"])

                resort_id = activity["locationId"]
                if not re.fullmatch(r"[A-Za-z0-9_-]+", resort_id) or not activity["locationName"]:
                    raise ValueError("the export has no identified resort")
                lon, lat = float(activity["centerLong"]), float(activity["centerLat"])
                if resort_id not in resorts:
                    resorts[resort_id] = {
                        "name": activity["locationName"],
                        "origin": (lon, lat, METERS_PER_DEGREE * math.cos(math.radians(lat))),
                        "centers": [],
                        "seasons": defaultdict(lambda: {**empty_stats(), "dates": set(), "cells": Counter(), "lifts": []}),
                    }
                resort = resorts[resort_id]
                resort["centers"].append((lon, lat))

                offset = timezone(timedelta(hours=float(activity["timeZoneOffset"])))
                date = parse_time(activity["start"]).astimezone(offset).date()
                # Group July through June. Exact dates are used only for counting ski days.
                year = date.year - (date.month < 7)
                season = resort["seasons"][year]
                season["dates"].add(date)
                all_dates.add(date)
                season["sessions"] += 1
                season["runs"] += int(activity["runCount"])
                season["descentM"] += float(activity["descent"])
                season["distanceM"] += float(activity["distance"])

                points = read_points(archive)
                timestamps = [point[0] for point in points]
                for action in metadata.findall("./actions/Action"):
                    if action.get("type") == "Run":
                        season["cells"].update(run_cells(action_points(points, timestamps, action.attrib), resort["origin"]))
                    elif action.get("type") == "Lift":
                        lift = recorded_lift(action_points(points, timestamps, action.attrib), resort["origin"][2])
                        if lift:
                            season["lifts"].append((action.get("trackIDs"), *lift))
        except Exception as error:
            raise SystemExit(f"Could not import {path.name}: {error}") from error

    catalog = []
    totals = empty_stats()
    output.mkdir(parents=True, exist_ok=True)
    for resort_id, resort in sorted(resorts.items()):
        place = RESORT_LABELS.get(resort_id, {})
        origin_lon, origin_lat, x_scale = resort["origin"]
        cells = sorted({cell for season in resort["seasons"].values() for cell in season["cells"]})
        cell_index = {cell: index for index, cell in enumerate(cells)}
        coordinates = [[
            round(origin_lon + (x + 0.5) * CELL_METERS / x_scale, 5),
            round(origin_lat + (y + 0.5) * CELL_METERS / METERS_PER_DEGREE, 5),
        ] for x, y in cells]
        # The marker is the center of the recorded ski area, averaged across sessions.
        center = [round(sum(axis) / len(axis), 5) for axis in zip(*resort["centers"])]
        lift_routes, lifts_by_season = collect_lift_routes(resort["seasons"], x_scale)
        mapped_points = coordinates + [point for route in lift_routes for point in route]
        longitudes, latitudes = zip(*(mapped_points or [center]))
        bounds = [[min(longitudes), min(latitudes)], [max(longitudes), max(latitudes)]]

        seasons = []
        stats = empty_stats()
        for year, season in sorted(resort["seasons"].items(), reverse=True):
            for key in stats:
                stats[key] += season[key]
            seasons.append({
                "year": year,
                "skiDays": len(season["dates"]),
                **{key: round(season[key]) for key in stats},
                "heat": [[cell_index[cell], count] for cell, count in sorted(season["cells"].items())],
                "lifts": sorted(lifts_by_season[year]),
            })
        for key in totals:
            totals[key] += stats[key]
        write_json(output / f"{resort_id}.json", {"coordinates": coordinates, "liftRoutes": lift_routes, "seasons": seasons})
        catalog.append({
            "id": resort_id,
            "name": resort["name"],
            "center": center,
            "bounds": bounds,
            "skiDays": sum(season["skiDays"] for season in seasons),
            **{key: round(value) for key, value in stats.items()},
            "displayName": place.get("name", resort["name"]),
            "region": place.get("region", ""),
            "bearing": place.get("bearing", 0),
            "labelSide": place.get("labelSide", "above"),
        })

    catalog.sort(key=lambda resort: (-resort["skiDays"], resort["displayName"]))
    write_json(output / "resorts.json", {
        "skiDays": len(all_dates),
        **{key: round(value) for key, value in totals.items()},
        "resorts": catalog,
    })
    print(f"Imported {len(seen)} sessions across {len(all_dates)} ski days and {len(catalog)} resorts.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT / "data")
    parser.add_argument("--output", type=Path, default=ROOT / "public" / "ski-data")
    args = parser.parse_args()
    build(args.source, args.output)
