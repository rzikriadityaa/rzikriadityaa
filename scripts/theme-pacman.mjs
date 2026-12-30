import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";

const target = resolve(process.argv[2] ?? "dist");

const PALETTES = {
  light: {
    "#ffffff": "#FFFFFF",
    "#ebedf0": "#E6E6E6",
    "#000000": "#000000",
    "#57606a": "#4A4A4A",
    "#9be9a8": "#C7C7C7",
    "#40c463": "#9A9A9A",
    "#30a14e": "#6B6B6B",
    "#216e39": "#333333",
    yellow: "#B0B0B0",
  },
  dark: {
    "#ffffff": "#FFFFFF",
    "#0d1117": "#000000",
    "#161b22": "#141414",
    "#8b949e": "#A3A3A3",
    "#39d353": "#E0E0E0",
    "#26a641": "#ADADAD",
    "#006d32": "#666666",
    "#0e4429": "#333333",
    yellow: "#D0D0D0",
  },
};

const NAMED_COLORS = /^(?:white|black|yellow|red|green|blue|orange|purple|pink|cyan|magenta)$/i;

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = new Uint32Array(256);

for (let n = 0; n < 256; n += 1) {
  let value = n;
  for (let k = 0; k < 8; k += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  CRC_TABLE[n] = value >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBuffer.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

function paethPredictor(left, above, upperLeft) {
  const estimate = left + above - upperLeft;
  const distanceToLeft = Math.abs(estimate - left);
  const distanceToAbove = Math.abs(estimate - above);
  const distanceToUpperLeft = Math.abs(estimate - upperLeft);

  if (distanceToLeft <= distanceToAbove && distanceToLeft <= distanceToUpperLeft) return left;
  if (distanceToAbove <= distanceToUpperLeft) return above;
  return upperLeft;
}

function grayscalePng(png) {
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("Unsupported embedded image: invalid PNG signature");

  let offset = 8;
  let header;
  const imageData = [];

  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === "IHDR") header = data;
    if (type === "IDAT") imageData.push(data);
    if (type === "IEND") break;
  }

  if (!header || imageData.length === 0) throw new Error("Unsupported embedded image: incomplete PNG");

  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const bitDepth = header[8];
  const colorType = header[9];
  const interlace = header[12];

  if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
    throw new Error("Unsupported embedded image: expected an 8-bit non-interlaced RGBA PNG");
  }

  const bytesPerPixel = 4;
  const stride = width * bytesPerPixel;
  const raw = inflateSync(Buffer.concat(imageData));
  const filtered = Buffer.alloc((stride + 1) * height);
  let previous = Buffer.alloc(stride);
  let cursor = 0;

  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor];
    cursor += 1;
    const row = Buffer.from(raw.subarray(cursor, cursor + stride));
    cursor += stride;

    for (let i = 0; i < stride; i += 1) {
      const left = i >= bytesPerPixel ? row[i - bytesPerPixel] : 0;
      const above = previous[i];
      const upperLeft = i >= bytesPerPixel ? previous[i - bytesPerPixel] : 0;

      if (filter === 1) row[i] = (row[i] + left) & 0xff;
      else if (filter === 2) row[i] = (row[i] + above) & 0xff;
      else if (filter === 3) row[i] = (row[i] + Math.floor((left + above) / 2)) & 0xff;
      else if (filter === 4) row[i] = (row[i] + paethPredictor(left, above, upperLeft)) & 0xff;
      else if (filter !== 0) throw new Error(`Unsupported embedded image filter: ${filter}`);
    }

    for (let i = 0; i < stride; i += bytesPerPixel) {
      const gray = Math.round(0.2126 * row[i] + 0.7152 * row[i + 1] + 0.0722 * row[i + 2]);
      row[i] = gray;
      row[i + 1] = gray;
      row[i + 2] = gray;
    }

    const rowStart = y * (stride + 1);
    filtered[rowStart] = 0;
    row.copy(filtered, rowStart + 1);
    previous = row;
  }

  const compressed = deflateSync(filtered, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", Buffer.from(header)),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function grayscaleHex(hex, alpha) {
  const red = Number.parseInt(hex.slice(1, 3), 16);
  const green = Number.parseInt(hex.slice(3, 5), 16);
  const blue = Number.parseInt(hex.slice(5, 7), 16);
  const gray = Math.round(0.2126 * red + 0.7152 * green + 0.0722 * blue);
  return `#${gray.toString(16).padStart(2, "0").repeat(3)}${alpha}`;
}

function themeSvg(svg, palette) {
  let themed = svg.replace(/#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?/g, (match, hex, alpha = "") => {
    const mapped = palette[`#${hex.toLowerCase()}`];
    return mapped ? `${mapped}${alpha}` : grayscaleHex(`#${hex}`, alpha.toLowerCase());
  });

  themed = themed.replace(
    /((?:fill|stroke|stop-color|color)\s*[:=]\s*["']?)([a-z]+)\b/gi,
    (match, prefix, color) => {
      if (!NAMED_COLORS.test(color)) return match;
      const normalized = color.toLowerCase();
      const mapped = palette[normalized] ?? (normalized === "white" ? "#FFFFFF" : normalized === "black" ? "#000000" : null);
      return mapped ? `${prefix}${mapped}` : match;
    },
  );

  const imageCache = new Map();
  let embeddedImages = 0;

  themed = themed.replace(/(data:image\/png;base64,)([A-Za-z0-9+/=]+)/g, (match, prefix, base64) => {
    if (!imageCache.has(base64)) {
      const converted = grayscalePng(Buffer.from(base64, "base64"));
      imageCache.set(base64, converted.toString("base64"));
    }
    embeddedImages += 1;
    return `${prefix}${imageCache.get(base64)}`;
  });

  return { themed, embeddedImages };
}

function findSvgs(directory) {
  const files = [];

  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) files.push(...findSvgs(path));
    else if (entry.toLowerCase().endsWith(".svg")) files.push(path);
  }

  return files;
}

const files = findSvgs(target);

if (files.length === 0) {
  console.error(`No SVG files found in ${target}`);
  process.exit(1);
}

for (const file of files) {
  const original = readFileSync(file, "utf8");
  const isDark = /dark/i.test(file) || /fill=["']#0d1117["']/i.test(original);
  const { themed, embeddedImages } = themeSvg(original, isDark ? PALETTES.dark : PALETTES.light);
  writeFileSync(file, themed);
  console.log(`${file}: themed with the ${isDark ? "dark" : "light"} monochrome palette (${embeddedImages} embedded images)`);
}
