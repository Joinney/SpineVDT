"use strict";

const BASE = "https://www.spine2d.net";
const FN_PREVIEW = "0c95baa398944d7b97131188189a2e2bdd6f5358dc21a66875f9a667cf9668ec"; // getSpinePreview
const FN_DETAIL = "840c5184f313b2d74d0c8d6aeb9a6efd1a75d44b053497abf5095fcfc546b7c2"; // getAssetDetail

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const LICENSES = { 1: "CC-BY-4.0", 2: "CC0", 3: "All rights reserved" };

function extractId(raw) {
  let decoded = raw || "";
  try {
    decoded = decodeURIComponent(decoded);
  } catch {}
  const m = UUID_RE.exec(decoded);
  return m ? m[0].toLowerCase() : null;
}

function safeName(s, fallback) {
  const cleaned = String(s || "").replace(/[\\/:*?"<>|\r\n]+/g, "_").trim();
  return cleaned || fallback;
}

function tsPayload(assetId) {
  const enc = JSON.stringify({
    t: { t: 10, i: 0, p: { k: ["data"], v: [{ t: 10, i: 1, p: { k: ["id"], v: [{ t: 1, s: assetId }] }, o: 0 }] }, o: 0 },
    f: 63,
    m: [],
  });
  return encodeURIComponent(enc);
}

function tsWalk(node) {
  if (Array.isArray(node)) return node.map(tsWalk);
  if (node && typeof node === "object") {
    const t = node.t;
    if (t === 10 || t === 11) {
      const p = node.p || {};
      const ks = p.k || [];
      const vs = p.v || [];
      const out = {};
      ks.forEach((k, i) => (out[k] = tsWalk(vs[i])));
      return out;
    }
    if (t === 9) return (node.a || []).map(tsWalk);
    if (t === 0 || t === 1 || t === 2 || t === 5) return node.s;
    return node;
  }
  return node;
}

async function callServerFn(hash, payload) {
  const res = await fetch(`${BASE}/_serverFn/${hash}?payload=${payload}`, {
    headers: { "x-tsr-serverfn": "true", "user-agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} từ spine2d.net`);
  const text = await res.text();
  if (!text) throw new Error("Server trả về rỗng (asset có thể không tồn tại hoặc không phải Spine).");
  return tsWalk(JSON.parse(text)).result;
}

function sniffExt(data) {
  if (data.length > 12 && data[0] === 0x89 && data[1] === 0x50) return ".png";
  if (data.length > 12 && data.slice(0, 4).toString() === "RIFF" && data.slice(8, 12).toString() === "WEBP") return ".webp";
  return ".bin";
}

function mimeFromExt(name) {
  if (/\.webp$/i.test(name)) return "image/webp";
  if (/\.jpe?g$/i.test(name)) return "image/jpeg";
  return "image/png";
}

function decodeB64(v) {
  return v ? Buffer.from(v, "base64") : null;
}

function texturesOf(result) {
  const out = [];
  const seen = new Set();
  const push = (name, data) => {
    if (!data || !data.length) return;
    const key = String(name).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name, data });
  };
  const names = Array.isArray(result.textureNames) ? result.textureNames : [];
  const main = result.pngBase64;
  if (typeof main === "string" && main) {
    push(names[0] || "texture", decodeB64(main));
  } else if (Array.isArray(main)) {
    for (const it of main) {
      if (it && it.base64) push(it.name || names[out.length] || "texture", decodeB64(it.base64));
    }
  }
  const pages = result.pngBase64s;
  if (Array.isArray(pages) && pages.length) {
    for (const it of pages) {
      if (it && it.base64) push(it.name || names[out.length] || `texture_${out.length}`, decodeB64(it.base64));
    }
  } else if (typeof pages === "string" && pages) {
    push("texture_slim", decodeB64(pages));
  }
  return out;
}

// ---------- Zero-dependency ZIP builder (store method) ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0 ^ -1;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff];
  return (c ^ -1) >>> 0;
}

function dosDateTime(d) {
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) & 31);
  const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, date };
}

function buildZip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const now = dosDateTime(new Date());

  const u16 = (v) => Buffer.from([v & 255, (v >>> 8) & 255]);
  const u32 = (v) => Buffer.from([v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]);

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data);
    const crc = crc32(data);

    const local = Buffer.concat([
      u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(now.time), u16(now.date),
      u32(crc), u32(data.length), u32(data.length),
      u16(nameBuf.length), u16(0), nameBuf,
    ]);
    chunks.push(local, data);

    central.push(
      Buffer.concat([
        u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(now.time), u16(now.date),
        u32(crc), u32(data.length), u32(data.length),
        u16(nameBuf.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), nameBuf,
      ])
    );
    offset += local.length + data.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length),
    u32(centralBuf.length), u32(offset), u16(0),
  ]);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

async function fetchSpine2dAsset(id) {
  const payload = tsPayload(id);
  const [detail, preview] = await Promise.all([
    callServerFn(FN_DETAIL, payload).catch(() => null),
    callServerFn(FN_PREVIEW, payload),
  ]);

  const base = safeName(
    detail ? detail.name : preview.textureNames?.[0]?.replace(/\.[a-z]+$/i, ""),
    id.slice(0, 8)
  ).replace(/\s+/g, "_");

  const skelExt = (preview.skelExt || "json").replace(/^\./, "");
  const skelBuf = decodeB64(preview.skeletonBase64);
  const atlasBuf = decodeB64(preview.atlasBase64);

  let spineVersion = "";
  if (skelBuf && skelExt === "json") {
    try {
      spineVersion = JSON.parse(skelBuf.toString("utf8")).skeleton?.spine || "";
    } catch {}
  }

  const texNames = Array.isArray(preview.textureNames) ? preview.textureNames : [];
  const textures = texturesOf(preview).map((t, i) => {
    const raw = safeName(texNames[i] || t.name, `${base}_page${i + 1}`);
    const nm = /\.[a-z0-9]+$/i.test(raw) ? raw : raw + sniffExt(t.data);
    return {
      name: nm,
      mime: mimeFromExt(nm),
      data: t.data,
      base64: t.data.toString("base64"),
    };
  });

  return {
    ok: true,
    id,
    baseName: base,
    name: detail ? detail.name : base,
    license: detail ? (LICENSES[detail.license] || detail.license || "") : "",
    anims: preview.animationNames || [],
    locked: preview.lockedAnimations || [],
    skins: preview.skinNames || [],
    spineVersion,
    skelExt,
    skeletonBase64: skelBuf ? skelBuf.toString("base64") : "",
    atlasBase64: atlasBuf ? atlasBuf.toString("base64") : "",
    textures: textures.map(({ name, mime, base64 }) => ({ name, mime, base64 })),
    buildZipBuffer() {
      const files = [];
      if (skelBuf) files.push({ name: `${base}.${skelExt}`, data: skelBuf });
      if (atlasBuf) files.push({ name: `${base}.atlas`, data: atlasBuf });
      for (const t of textures) files.push({ name: t.name, data: t.data });
      return buildZip(files);
    },
  };
}

module.exports = {
  extractId,
  fetchSpine2dAsset,
};
