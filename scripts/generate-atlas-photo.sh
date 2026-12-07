#!/usr/bin/env bash

# Generate an optimized photo for a mountain atlas entry.

set -euo pipefail

usage() {
  echo "Usage: $0 --id <entry-id> --source <image-path> [--replace]" >&2
}

entry_id=""
source_path=""
replace_existing=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --id)
      [[ $# -ge 2 ]] || { usage; exit 1; }
      entry_id="$2"
      shift 2
      ;;
    --source)
      [[ $# -ge 2 ]] || { usage; exit 1; }
      source_path="$2"
      shift 2
      ;;
    --replace)
      replace_existing=true
      shift
      ;;
    *)
      usage
      exit 1
      ;;
  esac
done

if [[ -z "$entry_id" || -z "$source_path" ]]; then
  usage
  exit 1
fi

if [[ ! "$entry_id" =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ ]]; then
  echo "Entry ID may only contain letters, numbers, underscores, and hyphens." >&2
  exit 1
fi

if [[ ! -f "$source_path" ]]; then
  echo "Source photograph does not exist: $source_path" >&2
  exit 1
fi

for command in ffmpeg ffprobe node; do
  command -v "$command" >/dev/null 2>&1 || {
    echo "$command is required." >&2
    exit 1
  }
done

script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
project_root="$(cd "$script_directory/.." && pwd)"
output_directory="$project_root/public/images/mountains"
output_path="$output_directory/$entry_id.jpg"

mkdir -p "$output_directory"
if [[ -e "$output_path" && "$replace_existing" != true ]]; then
  echo "Refusing to overwrite existing photograph: $output_path" >&2
  exit 1
fi

temporary_directory="$(mktemp -d "$output_directory/.${entry_id}.XXXXXX")"
temporary_path="$temporary_directory/output.jpg"
trap 'rm -f "$temporary_path"; rmdir "$temporary_directory"' EXIT

ffmpeg -hide_banner -loglevel error -y -i "$source_path" \
  -map_metadata -1 \
  -vf "scale=w='min(iw,1414)':h='min(ih,1414)':force_original_aspect_ratio=decrease:force_divisible_by=2" \
  -frames:v 1 \
  -q:v 3 \
  "$temporary_path"

photo_size="$(ffprobe -v error -select_streams v:0 \
  -show_entries stream=width,height -of csv=s=x:p=0 "$temporary_path")"
photo_width="${photo_size%x*}"
photo_height="${photo_size#*x}"
if [[ ! "$photo_width" =~ ^[1-9][0-9]*$ || ! "$photo_height" =~ ^[1-9][0-9]*$ ]]; then
  echo "Could not read the size of the generated photograph." >&2
  exit 1
fi

mv "$temporary_path" "$output_path"
rmdir "$temporary_directory"
trap - EXIT
echo "Created ${output_path#$project_root/} (${photo_width}x${photo_height})"

# Record the photo and its size on the atlas entry so the card can reserve the
# right shape before the image loads.
node - "$project_root/src/content/mountains/entries.json" "$entry_id" \
  "/images/mountains/$entry_id.jpg" "$photo_width" "$photo_height" <<'NODE'
const fs = require('fs');
const [file, id, image, width, height] = process.argv.slice(2);
const source = fs.readFileSync(file, 'utf8');
const entry = JSON.parse(source).entries.find((candidate) => candidate.id === id);
const imageLines = (indent) =>
  [
    `${indent}"image": ${JSON.stringify(image)},`,
    `${indent}"imageWidth": ${Number(width)},`,
    `${indent}"imageHeight": ${Number(height)},`,
  ].join('\n');
if (!entry) {
  console.log(`No atlas entry "${id}" yet. Add these fields to it:`);
  console.log(imageLines('  '));
  process.exit(0);
}

// Edit the entry's lines in place so the rest of the file keeps its
// hand-written formatting (compact objects, ratings such as 9.0).
const lines = source.split('\n');
const idLine = lines.findIndex((line) =>
  line.trim().startsWith(`"id": ${JSON.stringify(id)},`),
);
if (idLine === -1) {
  console.error(`Could not find the "id" line for "${id}" in the expected format.`);
  console.log('Add these fields to the entry by hand:');
  console.log(imageLines('    '));
  process.exit(1);
}
const indent = lines[idLine].match(/^\s*/)[0];
// The entry ends at the first closing brace indented less than its own
// properties; nested objects such as gatewayAirport close at a deeper indent.
let close = idLine;
while (
  close < lines.length &&
  !(/^\s*},?$/.test(lines[close]) &&
    lines[close].match(/^\s*/)[0].length < indent.length)
) {
  close++;
}
if (close >= lines.length) {
  console.error(`Could not find the end of the entry "${id}".`);
  process.exit(1);
}
const body = lines
  .slice(idLine, close)
  .filter((line) => !/^\s*"(image|imageWidth|imageHeight)":/.test(line));
let at = body.findIndex((line) => /^\s*"(imagePosition|imageAlt)":/.test(line));
if (at === -1) {
  // Append after the last property, which then needs a trailing comma.
  body[body.length - 1] = body[body.length - 1].replace(/,?$/, ',');
  at = body.length;
}
const inserted = imageLines(indent).split('\n');
if (at === body.length) {
  inserted[inserted.length - 1] = inserted[inserted.length - 1].replace(/,$/, '');
}
body.splice(at, 0, ...inserted);
lines.splice(idLine, close - idLine, ...body);
const output = lines.join('\n');
JSON.parse(output);
fs.writeFileSync(file, output);
console.log(`Updated atlas entry "${id}".`);
if (!entry.imageAlt) console.log('Remember to add imageAlt for this entry.');
NODE
