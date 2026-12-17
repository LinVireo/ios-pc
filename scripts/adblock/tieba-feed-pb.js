/**
 * 百度贴吧信息流 Protobuf 二进制净化（去横幅/热榜广告/推荐吧、视频贴降级普通贴）
 * Upstream: https://github.com/yisaings/surge/blob/main/tieba/tieba-feed.js (Surge -> Loon/QX port)
 * 兼容：Loon/Surge ($response.body 为 Uint8Array) 与 QX ($response.bodyBytes 为 ArrayBuffer)
 */
(() => {
  const req = globalThis.$request || {};
  const res = globalThis.$response || {};
  const done = globalThis.$done;
  const passthrough = () => done({});

  let body = null;
  let isQXBytes = false;
  if (res.body && ArrayBuffer.isView(res.body)) {
    body = new Uint8Array(res.body.buffer, res.body.byteOffset, res.body.byteLength);
  } else if (res.bodyBytes && ArrayBuffer.isView(res.bodyBytes)) {
    body = new Uint8Array(res.bodyBytes.buffer, res.bodyBytes.byteOffset, res.bodyBytes.byteLength);
    isQXBytes = true;
  } else if (res.bodyBytes && Object.prototype.toString.call(res.bodyBytes) === "[object ArrayBuffer]") {
    body = new Uint8Array(res.bodyBytes);
    isQXBytes = true;
  }
  if (!body) return passthrough();

  const finish = (out) =>
    done(
      isQXBytes
        ? { bodyBytes: out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) }
        : { body: out }
    );

  function readVarint(bytes, pos) {
    let value = 0;
    let shift = 0;
    while (pos < bytes.length && shift < 53) {
      const byte = bytes[pos++];
      value += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return [value, pos];
      shift += 7;
    }
    throw new Error("bad varint");
  }

  function writeVarint(value) {
    const out = [];
    while (value > 127) {
      out.push((value & 0x7f) | 0x80);
      value = Math.floor(value / 128);
    }
    out.push(value);
    return out;
  }

  function parseFields(bytes) {
    const fields = [];
    let pos = 0;
    while (pos < bytes.length) {
      const start = pos;
      const [tag, nextPos] = readVarint(bytes, pos);
      pos = nextPos;
      const fieldNo = Math.floor(tag / 8);
      const wireType = tag & 7;
      if (fieldNo <= 0) throw new Error("bad field number");
      let payloadStart = -1;
      let payloadEnd = -1;
      if (wireType === 0) {
        payloadStart = pos;
        pos = readVarint(bytes, pos)[1];
        payloadEnd = pos;
      } else if (wireType === 1) {
        pos += 8;
      } else if (wireType === 2) {
        const [len, afterLen] = readVarint(bytes, pos);
        pos = afterLen;
        payloadStart = pos;
        payloadEnd = pos + len;
        pos = payloadEnd;
      } else if (wireType === 5) {
        pos += 4;
      } else {
        throw new Error("unsupported wire type " + wireType);
      }
      if (pos > bytes.length) throw new Error("truncated field");
      fields.push({ fieldNo, wireType, start, end: pos, payloadStart, payloadEnd });
    }
    return fields;
  }

  function concat(parts) {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
      out.set(p, offset);
      offset += p.length;
    }
    return out;
  }

  function wrapField(fieldNo, payload) {
    return concat([
      new Uint8Array(writeVarint(fieldNo * 8 + 2)),
      new Uint8Array(writeVarint(payload.length)),
      payload,
    ]);
  }

  function payloadOf(bytes, field) {
    return bytes.subarray(field.payloadStart, field.payloadEnd);
  }

  function findField(bytes, fieldNo) {
    for (const f of parseFields(bytes)) {
      if (f.fieldNo === fieldNo && f.wireType === 2) return f;
    }
    return null;
  }

  function replacePayload(bytes, fieldNo, newPayload) {
    const fields = parseFields(bytes);
    const parts = [];
    let replaced = false;
    for (const f of fields) {
      if (!replaced && f.fieldNo === fieldNo && f.wireType === 2) {
        parts.push(wrapField(fieldNo, newPayload));
        replaced = true;
      } else {
        parts.push(bytes.subarray(f.start, f.end));
      }
    }
    if (!replaced) throw new Error("field " + fieldNo + " not found");
    return concat(parts);
  }

  function bytesOf(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }

  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function indexOfBytes(hay, needle) {
    if (needle.length === 0 || hay.length < needle.length) return -1;
    for (let i = 0; i <= hay.length - needle.length; i++) {
      let ok = true;
      for (let j = 0; j < needle.length; j++) {
        if (hay[i + j] !== needle[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return i;
    }
    return -1;
  }

  function hasFieldNo(bytes, fieldNo) {
    for (const f of parseFields(bytes)) {
      if (f.fieldNo === fieldNo) return true;
    }
    return false;
  }

  const EMPTY = new Uint8Array(0);
  const TB_VIDEO = bytesOf("tb-video.bdstatic.com");
  const REC_FORUM = bytesOf("recommend_forum");
  const BANNER_CARD = bytesOf("banner_card");
  const CARD_TYPE = bytesOf("card_type");
  const VIDEO = bytesOf("video");
  const NORMAL = bytesOf("normal");

  function filterHotCard(payload) {
    const parts = [];
    for (const f of parseFields(payload)) {
      if (f.fieldNo === 1 && f.wireType === 2) {
        const sub = payloadOf(payload, f);
        let hot = false;
        let isBanner = false;
        try {
          hot = hasFieldNo(sub, 12);
        } catch (_e) {}
        try {
          const firstF = findField(sub, 1);
          if (firstF && bytesEqual(payloadOf(sub, firstF), BANNER_CARD)) isBanner = true;
        } catch (_e) {}
        if (!hot && !isBanner) parts.push(payload.subarray(f.start, f.end));
      } else {
        parts.push(payload.subarray(f.start, f.end));
      }
    }
    return concat(parts);
  }

  function setCardTypeNormal(meta) {
    const fields = parseFields(meta);
    const parts = [];
    let changed = false;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.fieldNo === 1 && f.wireType === 2 && bytesEqual(payloadOf(meta, f), CARD_TYPE)) {
        if (
          i + 1 < fields.length &&
          fields[i + 1].fieldNo === 2 &&
          fields[i + 1].wireType === 2 &&
          bytesEqual(payloadOf(meta, fields[i + 1]), VIDEO)
        ) {
          parts.push(meta.subarray(f.start, f.end));
          parts.push(wrapField(2, NORMAL));
          changed = true;
          i++;
          continue;
        }
      }
      parts.push(meta.subarray(f.start, f.end));
    }
    return changed ? concat(parts) : null;
  }

  function convertVideoPost(item) {
    const parts = [];
    let changed = false;
    for (const f of parseFields(item)) {
      if (f.fieldNo === 79) {
        changed = true;
        continue;
      }
      if (f.fieldNo === 234 && f.wireType === 2) {
        const newMeta = setCardTypeNormal(payloadOf(item, f));
        if (newMeta) {
          parts.push(wrapField(234, newMeta));
          changed = true;
        } else {
          parts.push(item.subarray(f.start, f.end));
        }
        continue;
      }
      parts.push(item.subarray(f.start, f.end));
    }
    return changed ? concat(parts) : null;
  }

  function filterRecForum(payload) {
    const parts = [];
    for (const f of parseFields(payload)) {
      if (f.fieldNo === 2 && f.wireType === 2) {
        const item = payloadOf(payload, f);
        if (indexOfBytes(item, REC_FORUM) !== -1) continue;
      }
      parts.push(payload.subarray(f.start, f.end));
    }
    return concat(parts);
  }

  try {
    const url = req.url || "";
    const topF2 = findField(body, 2);
    if (!topF2) return passthrough();
    const f2 = payloadOf(body, topF2);

    if (url.includes("excellent/personalized")) {
      const parts = [];
      let changed = false;
      for (const f of parseFields(f2)) {
        if (f.fieldNo === 9 && f.wireType === 2) {
          if (f.payloadEnd - f.payloadStart > 0) changed = true;
          parts.push(wrapField(9, EMPTY));
        } else if (f.fieldNo === 27 && f.wireType === 2) {
          const newHot = filterHotCard(payloadOf(f2, f));
          if (newHot.length !== f.payloadEnd - f.payloadStart) changed = true;
          parts.push(wrapField(27, newHot));
        } else if (f.fieldNo === 2 && f.wireType === 2) {
          const p = payloadOf(f2, f);
          if (indexOfBytes(p, TB_VIDEO) !== -1) {
            const conv = convertVideoPost(p);
            if (conv) {
              parts.push(wrapField(2, conv));
              changed = true;
            } else {
              parts.push(f2.subarray(f.start, f.end));
            }
          } else {
            parts.push(f2.subarray(f.start, f.end));
          }
        } else {
          parts.push(f2.subarray(f.start, f.end));
        }
      }
      if (!changed) return passthrough();
      return finish(replacePayload(body, 2, concat(parts)));
    }

    if (url.includes("frs/page")) {
      let newF2 = f2;
      let changed = false;
      const midField = findField(f2, 2);
      if (midField) {
        const mid = payloadOf(f2, midField);
        if (findField(mid, 33)) {
          const newMid = replacePayload(mid, 33, EMPTY);
          newF2 = replacePayload(f2, 2, newMid);
          changed = true;
        }
      }
      const f126 = findField(newF2, 126);
      if (f126) {
        const oldLen = f126.payloadEnd - f126.payloadStart;
        const newF126 = filterRecForum(payloadOf(newF2, f126));
        if (newF126.length !== oldLen) {
          newF2 = replacePayload(newF2, 126, newF126);
          changed = true;
        }
      }
      if (!changed) return passthrough();
      return finish(replacePayload(body, 2, newF2));
    }

    if (url.includes("frs/threadlist")) {
      if (!findField(f2, 3)) return passthrough();
      const newF2c = replacePayload(f2, 3, EMPTY);
      return finish(replacePayload(body, 2, newF2c));
    }

    passthrough();
  } catch (_e) {
    passthrough();
  }
})();
