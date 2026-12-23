import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { readZip, writeZip } from './zip.mjs';
import { ROOT_DIR } from './core.mjs';

function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function encodeXmlEntities(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeWhitespace(text) {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function docxXmlToText(xml) {
  const cleaned = xml
    .replace(/<w:tab\b[^>]*\/>/gi, '\t')
    .replace(/<w:br\b[^>]*\/>/gi, '\n')
    .replace(/<\/w:p>/gi, '\n')
    .replace(/<\/w:tc>/gi, ' | ')
    .replace(/<\/w:tr>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeXmlEntities(cleaned);
}

function unescapePdfString(s) {
  return s
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function decodePdfHex(hex) {
  const clean = hex.replace(/\s+/g, '');
  const padded = clean.length % 2 === 1 ? clean + '0' : clean;
  const buf = Buffer.from(padded, 'hex');
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    let out = '';
    for (let i = 2; i + 1 < buf.length; i += 2) out += String.fromCharCode((buf[i] << 8) | buf[i + 1]);
    return out;
  }
  return buf.toString('latin1').replace(/[^\x20-\x7E\r\n\t]/g, '');
}

export function extractTextFromBuffer(buffer, ext) {
  const cleanExt = ext.toLowerCase().replace(/^\./, '');
  if (cleanExt === 'txt' || cleanExt === 'md' || cleanExt === 'csv') {
    return normalizeWhitespace(buffer.toString('utf8').replace(/^\uFEFF/, ''));
  }
  if (cleanExt === 'docx') {
    const files = readZip(buffer);
    const chunks = [];
    for (const [name, content] of files.entries()) {
      if (/^word\/header\d*\.xml$/i.test(name)) chunks.push(docxXmlToText(content.toString('utf8')));
    }
    const doc = files.get('word/document.xml');
    if (!doc) throw new Error('DOCX file is missing word/document.xml.');
    chunks.push(docxXmlToText(doc.toString('utf8')));

    const rels = files.get('word/_rels/document.xml.rels');
    if (rels) {
      const relStr = rels.toString('utf8');
      const linkMatches = [...relStr.matchAll(/Target="(https?:\/\/[^"]*linkedin\.com[^"]*|mailto:[^"]+)"/gi)].map((m) => m[1]);
      if (linkMatches.length) chunks.push('Links:\n' + [...new Set(linkMatches)].join('\n'));
    }
    for (const [name, content] of files.entries()) {
      if (/^word\/footer\d*\.xml$/i.test(name)) chunks.push(docxXmlToText(content.toString('utf8')));
    }
    return normalizeWhitespace(chunks.filter(Boolean).join('\n'));
  }
  if (cleanExt === 'pdf') {
    const raw = buffer.toString('latin1');
    const streams = [];
    const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let m;
    while ((m = streamRegex.exec(raw)) !== null) {
      const sBuf = Buffer.from(m[1], 'latin1');
      let decoded = null;
      try { decoded = zlib.inflateSync(sBuf).toString('latin1'); } catch {}
      if (!decoded) {
        try { decoded = zlib.inflateRawSync(sBuf).toString('latin1'); } catch {}
      }
      streams.push(decoded || m[1]);
    }

    const parts = [];
    for (const content of streams) {
      if (!content.includes('BT') || !content.includes('ET')) continue;
      for (const bt of content.matchAll(/BT([\s\S]*?)ET/g)) {
        let line = '';
        for (const op of bt[1].matchAll(/\[([\s\S]*?)\]\s*TJ|\(([^()]*(?:\\.[^()]*)*)\)\s*Tj|<([0-9A-Fa-f\s]+)>\s*Tj/g)) {
          if (op[1]) {
            for (const item of op[1].matchAll(/\(([^()]*(?:\\.[^()]*)*)\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)/g)) {
              if (item[1]) line += unescapePdfString(item[1]);
              else if (item[2]) line += decodePdfHex(item[2]);
              else if (item[3] && Number(item[3]) < -140) line += ' ';
            }
          } else if (op[2]) line += unescapePdfString(op[2]);
          else if (op[3]) line += decodePdfHex(op[3]);
        }
        if (line.trim()) parts.push(line.trim());
      }
    }
    for (const uri of raw.matchAll(/\/URI\s*\(([^)]+)\)/g)) {
      const u = unescapePdfString(uri[1]);
      if (/linkedin\.com|mailto:/i.test(u)) parts.push(u);
    }
    const text = normalizeWhitespace(parts.join('\n'));
    if (text.length < 10) {
      throw new Error('Could not extract readable text from this PDF (it may be a scanned image PDF). Please upload a text-based PDF, DOCX, or TXT file.');
    }
    return text;
  }
  throw new Error(`Unsupported file format: .${cleanExt}. Please upload PDF, DOCX, or TXT.`);
}

// Selective Candidate Name Detection (preserves first name, flags last name for redaction)
export function detectCandidateName(text, filename = '') {
  const stopWords = new Set([
    'resume', 'curriculum', 'vitae', 'cv', 'profile', 'summary', 'experience', 'objective',
    'skills', 'contact', 'email', 'phone', 'mobile', 'address', 'linkedin', 'github', 'portfolio',
    'engineer', 'developer', 'manager', 'consultant', 'architect', 'analyst', 'lead', 'senior',
    'junior', 'staff', 'software', 'data', 'cloud', 'full', 'stack', 'hyderabad', 'bangalore',
    'bengaluru', 'chennai', 'mumbai', 'pune', 'india', 'usa', 'professional'
  ]);

  const lines = text.trim().split(/\r?\n/).slice(0, 12);
  for (const rawLine of lines) {
    let line = rawLine.trim().replace(/^(name|candidate|applicant)\s*[:\-]\s*/i, '');
    line = line.split('|')[0].split('•')[0].trim();
    // Strip trailing inline phone/email/URL on the same header line (e.g. "JOHN DOE   +91 9876543210")
    line = line.replace(/\s+(?:\+?\d[\d\s.\-()]{8,}|[A-Za-z0-9._%+-]+@[^\s]+|https?:\/\/[^\s]+|www\.[^\s]+).*$/i, '').trim();
    if (!line || line.length > 55 || /@|http|www\.|\d{3,}/i.test(line)) continue;
    line = line.replace(/^(Mr\.?|Mrs\.?|Ms\.?|Dr\.?|Prof\.?)\s+/i, '').trim();
    const tokens = line.split(/\s+/).filter(Boolean);
    if (tokens.length < 2 || tokens.length > 4) continue;
    const valid = tokens.every((tok) => {
      const clean = tok.replace(/[^A-Za-z'-]/g, '');
      return clean.length >= 1 && clean.length <= 22 && !stopWords.has(clean.toLowerCase());
    });
    if (valid) {
      return {
        full_name: tokens.join(' '),
        first_name: tokens[0],
        last_name: tokens[tokens.length - 1],
      };
    }
  }

  const stem = path.parse(filename).name;
  const parts = stem.split(/[\s_-]+/).filter((p) => /^[A-Za-z]{2,20}$/.test(p) && !stopWords.has(p.toLowerCase()));
  if (parts.length >= 2) {
    return { full_name: `${parts[0]} ${parts[1]}`, first_name: parts[0], last_name: parts[1] };
  }
  return { full_name: '', first_name: '', last_name: '' };
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Locate exact character spans for qualified personal details without mutating text or layout.
// Matches existing repo definitions: LinkedIn URLs/handles, email addresses, phone numbers, and last name only (preserving first name).
export function findPersonalDetailSpans(text, nameInfo, stats = null) {
  if (!text) return [];
  const spans = [];
  const overlapsExisting = (start, end) => spans.some((s) => start < s.end && end > s.start);
  const addSpan = (start, end, type) => {
    if (end <= start || overlapsExisting(start, end)) return;
    spans.push({ start, end, type });
    if (stats) {
      if (type === 'linkedin') stats.linkedin_redacted++;
      else if (type === 'email') stats.emails_redacted++;
      else if (type === 'phone') stats.phones_redacted++;
      else if (type === 'last_name') stats.last_name_redacted = true;
    }
  };

  // 1. LinkedIn URLs & handles
  const linkedinPatterns = [
    /https?:\/\/(?:[a-z0-9-]+\.)?linkedin\.com\/[^\s)\],;<>"]*/gi,
    /\b(?:www\.)?linkedin\.com\/(?:in|pub|profile)\/[^\s)\],;<>"]*/gi,
    /\blinkedin\s*[:\-]\s*[^\s|,;\n]+/gi,
  ];
  for (const pat of linkedinPatterns) {
    for (const m of text.matchAll(pat)) {
      addSpan(m.index, m.index + m[0].length, 'linkedin');
    }
  }

  // 2. Email addresses
  for (const m of text.matchAll(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g)) {
    addSpan(m.index, m.index + m[0].length, 'email');
  }

  // 3. Phone numbers (10-15 digits; Indian 5+5, 10-digit, US & international formats without touching years)
  for (const m of text.matchAll(/(?<![A-Za-z0-9])(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?){1,4}\d{3,10}(?![A-Za-z0-9])/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) continue;
    addSpan(m.index, m.index + m[0].length, 'phone');
  }

  // 4. ONLY Last Name (keep first/given name intact!)
  const first = (nameInfo?.first_name || '').trim();
  const last = (nameInfo?.last_name || '').trim();
  if (last && last.length >= 2 && last.toLowerCase() !== first.toLowerCase()) {
    const escLast = escapeRegExp(last);
    const soloRe = new RegExp(`\\b${escLast}\\b`, 'gi');
    for (const m of text.matchAll(soloRe)) {
      addSpan(m.index, m.index + m[0].length, 'last_name');
    }
  }

  spans.sort((a, b) => a.start - b.start);
  return spans;
}

// Layout-preserving plain-text fallback (plain TXT has no color metadata, so mask with equal-length spaces to preserve geometry/line-breaks)
export function redactText(text, nameInfo, stats) {
  const spans = findPersonalDetailSpans(text, nameInfo, stats);
  if (!spans.length) return text;
  let out = '';
  let cursor = 0;
  for (const sp of spans) {
    if (sp.start > cursor) out += text.slice(cursor, sp.start);
    out += text.slice(sp.start, sp.end).replace(/[^\r\n\t]/g, ' ');
    cursor = sp.end;
  }
  if (cursor < text.length) out += text.slice(cursor);
  return out;
}

function parseRgbPng(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const data = fs.readFileSync(filePath);
  if (data.length < 33 || data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  let pos = 8, w = 0, h = 0, bitDepth = 0, colorType = 0;
  const idatParts = [];
  while (pos + 8 <= data.length) {
    const len = data.readUInt32BE(pos);
    const type = data.subarray(pos + 4, pos + 8).toString('ascii');
    const chunkData = data.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      w = chunkData.readUInt32BE(0);
      h = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
    } else if (type === 'IDAT') {
      idatParts.push(chunkData);
    } else if (type === 'IEND') break;
  }
  if (!w || !h || bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) return null;
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const bpp = colorType === 6 ? 4 : 3;
  const stride = w * bpp;
  const rgb = Buffer.alloc(w * h * 3);
  let prevRow = Buffer.alloc(stride);
  let offset = 0, outPos = 0;

  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
  };

  for (let y = 0; y < h; y++) {
    const filter = raw[offset++];
    const recon = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const byte = raw[offset++];
      const a = x >= bpp ? recon[x - bpp] : 0;
      const b = prevRow[x];
      const c = x >= bpp ? prevRow[x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xFF;
      else if (filter === 2) val = (byte + b) & 0xFF;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xFF;
      else if (filter === 4) val = (byte + paeth(a, b, c)) & 0xFF;
      recon[x] = val;
    }
    prevRow = recon;
    if (bpp === 3) {
      recon.copy(rgb, outPos);
      outPos += stride;
    } else {
      for (let px = 0; px < w; px++) {
        const i = px * 4;
        const alpha = recon[i + 3] / 255;
        rgb[outPos++] = Math.round(recon[i] * alpha + 255 * (1 - alpha));
        rgb[outPos++] = Math.round(recon[i + 1] * alpha + 255 * (1 - alpha));
        rgb[outPos++] = Math.round(recon[i + 2] * alpha + 255 * (1 - alpha));
      }
    }
  }
  return { w, h, rgb };
}

function escapePdfText(str) {
  return str
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapTextLinesWithSpans(text, maxChars = 86, spans = []) {
  const result = [];
  const norm = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let offset = 0;
  const rawLines = norm.split('\n');
  rawLines.forEach((raw, idx) => {
    const lineStart = offset;
    offset += raw.length + 1;
    const leadMatch = raw.match(/^\s*/);
    const leadLen = leadMatch ? leadMatch[0].length : 0;
    const trimmed = raw.trim();
    if (!trimmed) {
      result.push({ kind: 'blank', text: '', spans: [] });
      return;
    }
    const isHeading = (idx === 0 && trimmed.length < 60)
      || (trimmed.length <= 44 && /^[A-Z][A-Z0-9 &/-]{2,}$/.test(trimmed))
      || /^(SUMMARY|PROFILE|OBJECTIVE|EXPERIENCE|WORK EXPERIENCE|PROFESSIONAL EXPERIENCE|EDUCATION|SKILLS|TECHNICAL SKILLS|PROJECTS|CERTIFICATIONS|ACHIEVEMENTS):?$/i.test(trimmed);
    const limit = isHeading ? 70 : maxChars;
    const kind = isHeading ? 'heading' : 'body';

    // Map words with their exact offsets inside norm
    const wordRe = /\S+/g;
    const words = [];
    let wm;
    while ((wm = wordRe.exec(trimmed)) !== null) {
      words.push({ text: wm[0], absStart: lineStart + leadLen + wm.index });
    }

    let current = '';
    let curMap = []; // [{ localStart, localEnd, absStart }]
    const flush = () => {
      if (!current) return;
      const localSpans = [];
      for (const sp of spans) {
        for (const seg of curMap) {
          const segAbsEnd = seg.absStart + (seg.localEnd - seg.localStart);
          const ovStart = Math.max(sp.start, seg.absStart);
          const ovEnd = Math.min(sp.end, segAbsEnd);
          if (ovEnd > ovStart) {
            localSpans.push({
              start: seg.localStart + (ovStart - seg.absStart),
              end: seg.localStart + (ovEnd - seg.absStart),
            });
          }
        }
      }
      // Merge adjacent/overlapping localSpans (including intervening spaces between two redacted words of the same span)
      localSpans.sort((a, b) => a.start - b.start);
      const merged = [];
      for (const ls of localSpans) {
        if (merged.length && ls.start <= merged[merged.length - 1].end) {
          merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, ls.end);
        } else {
          merged.push({ ...ls });
        }
      }
      result.push({ kind, text: current, spans: merged });
      current = '';
      curMap = [];
    };

    for (const w of words) {
      const candidateLen = current.length + (current ? 1 : 0) + w.text.length;
      if (candidateLen <= limit) {
        if (current) {
          const spStart = current.length;
          current += ' ';
          // Map single joining space to original gap if covered by a multi-word span (e.g. phone "+91 98765 43210")
          const prevEnd = curMap[curMap.length - 1];
          const gapAbs = prevEnd ? prevEnd.absStart + (prevEnd.localEnd - prevEnd.localStart) : w.absStart - 1;
          curMap.push({ localStart: spStart, localEnd: spStart + 1, absStart: gapAbs });
        }
        const localStart = current.length;
        current += w.text;
        curMap.push({ localStart, localEnd: current.length, absStart: w.absStart });
      } else {
        flush();
        const chunk = w.text.length > limit ? w.text.slice(0, limit) : w.text;
        current = chunk;
        curMap = [{ localStart: 0, localEnd: chunk.length, absStart: w.absStart }];
      }
    }
    flush();
  });
  return result;
}

function buildCompanyPagePdfStream(pageW, pageH, logoInfo = null, logoResName = '/ImVitsLogo') {
  const marginX = Math.min(56.0, Math.max(36.0, pageW * 0.095));
  const contentW = Math.max(200.0, pageW - (marginX * 2.0));
  let stream = `1 1 1 rg 0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)} re f\n`;

  // Top navy & brand accent bar
  stream += `0.043 0.122 0.227 rg 0 ${(pageH - 8.0).toFixed(2)} ${pageW.toFixed(2)} 8.00 re f\n`;
  stream += `0.145 0.388 0.922 rg 0 ${(pageH - 11.0).toFixed(2)} ${pageW.toFixed(2)} 3.00 re f\n`;

  let y = pageH - 64.0;

  if (logoInfo && logoResName && logoInfo.w > 0 && logoInfo.h > 0) {
    const maxW = Math.min(220.0, contentW * 0.55);
    const maxH = 86.0;
    const scale = Math.min(maxW / logoInfo.w, maxH / logoInfo.h);
    const drawW = logoInfo.w * scale;
    const drawH = logoInfo.h * scale;
    const imgX = (pageW - drawW) / 2.0;
    const imgY = y - drawH;
    stream += `q ${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${imgX.toFixed(2)} ${imgY.toFixed(2)} cm ${logoResName} Do Q\n`;
    y = imgY - 28.0;
  } else {
    y -= 24.0;
  }

  const drawCentered = (text, fontSize, bold, rgb, yPos) => {
    const esc = escapePdfText(text);
    const approxW = text.length * fontSize * (bold ? 0.54 : 0.49);
    const x = Math.max(36.0, (pageW - approxW) / 2.0);
    const font = bold ? '/F2' : '/F1';
    return `BT ${font} ${fontSize.toFixed(1)} Tf ${rgb} rg 1 0 0 1 ${x.toFixed(2)} ${yPos.toFixed(2)} Tm (${esc}) Tj ET\n`;
  };

  stream += drawCentered('Visual IT Solutions Pvt Ltd', 20.0, true, '0.043 0.122 0.227', y);
  y -= 22.0;
  stream += drawCentered('IT Services  |  Consulting  |  Software Development  |  Technical Staffing  |  AI/ML & RPA', 9.5, false, '0.145 0.388 0.922', y);
  y -= 20.0;

  stream += `0.82 0.86 0.91 RG 0.8 w ${marginX.toFixed(2)} ${y.toFixed(2)} m ${(pageW - marginX).toFixed(2)} ${y.toFixed(2)} l S\n`;
  y -= 28.0;

  const boxH = 56.0;
  stream += `0.96 0.97 0.99 rg ${marginX.toFixed(2)} ${(y - boxH).toFixed(2)} ${contentW.toFixed(2)} ${boxH.toFixed(2)} re f\n`;
  stream += `0.85 0.89 0.94 RG 0.6 w ${marginX.toFixed(2)} ${(y - boxH).toFixed(2)} ${contentW.toFixed(2)} ${boxH.toFixed(2)} re S\n`;
  let infoY = y - 21.0;
  stream += `BT /F2 9.5 Tf 0.043 0.122 0.227 rg 1 0 0 1 ${(marginX + 16.0).toFixed(2)} ${infoY.toFixed(2)} Tm (${escapePdfText('Headquarters: Hyderabad, India    |    Website: https://visualit.in')}) Tj ET\n`;
  infoY -= 18.0;
  stream += `BT /F1 9.0 Tf 0.25 0.32 0.42 rg 1 0 0 1 ${(marginX + 16.0).toFixed(2)} ${infoY.toFixed(2)} Tm (${escapePdfText('Recruitment Platform: TalentLens AI (https://refrly.com)')}) Tj ET\n`;
  y -= (boxH + 30.0);

  stream += `BT /F2 12 Tf 0.043 0.122 0.227 rg 1 0 0 1 ${marginX.toFixed(2)} ${y.toFixed(2)} Tm (${escapePdfText('ABOUT VISUAL IT SOLUTIONS')}) Tj ET\n`;
  y -= 18.0;
  const aboutLines = [
    'Visual IT Solutions Pvt Ltd is a Hyderabad-based IT services, consulting, software development,',
    'technical staffing, and AI/ML & RPA delivery partner. Through TalentLens AI (refrly.com), our',
    'recruitment workflow aligns thoroughly vetted engineering and consulting talent with enterprise',
    'business outcomes across India and global delivery hubs.',
  ];
  for (const al of aboutLines) {
    stream += `BT /F1 9.8 Tf 0.18 0.24 0.33 rg 1 0 0 1 ${marginX.toFixed(2)} ${y.toFixed(2)} Tm (${escapePdfText(al)}) Tj ET\n`;
    y -= 15.0;
  }
  y -= 16.0;

  stream += `BT /F2 12 Tf 0.043 0.122 0.227 rg 1 0 0 1 ${marginX.toFixed(2)} ${y.toFixed(2)} Tm (${escapePdfText('RECRUITMENT, CONSULTING & DELIVERY CAPABILITIES')}) Tj ET\n`;
  y -= 20.0;
  const capabilities = [
    ['Talent Sourcing', 'Targeted sourcing across Full-Stack, Cloud, Data Engineering, Enterprise ERP, AI/ML, and RPA.'],
    ['Technical & Soft-Skills Vetting', 'Structured multi-perspective evaluation balancing architecture depth and hiring bar calibration.'],
    ['Contract & Full-Time IT Staffing', 'Staff augmentation, contract-to-hire (C2H), dedicated offshore pods, and permanent placement.'],
    ['AI/ML & Consulting Alignment', 'Domain-aligned engineers for enterprise modernization, MLOps, and RPA transformation roadmaps.'],
    ['Client Delivery & Branded Dossiers', 'Privacy-safe blind candidate submissions and client-ready technical profiles via TalentLens AI.'],
  ];
  for (const [title, desc] of capabilities) {
    if (y < 76.0) break;
    stream += `0.145 0.388 0.922 rg ${(marginX + 2.0).toFixed(2)} ${(y + 2.0).toFixed(2)} 4.5 4.5 re f\n`;
    stream += `BT /F2 10 Tf 0.043 0.122 0.227 rg 1 0 0 1 ${(marginX + 14.0).toFixed(2)} ${y.toFixed(2)} Tm (${escapePdfText(title)}) Tj ET\n`;
    y -= 14.0;
    stream += `BT /F1 9.0 Tf 0.27 0.33 0.43 rg 1 0 0 1 ${(marginX + 14.0).toFixed(2)} ${y.toFixed(2)} Tm (${escapePdfText(desc)}) Tj ET\n`;
    y -= 20.0;
  }

  stream += `0.85 0.89 0.94 RG 0.6 w ${marginX.toFixed(2)} 48.00 m ${(pageW - marginX).toFixed(2)} 48.00 l S\n`;
  stream += drawCentered('Presented by Visual IT Solutions Pvt Ltd  |  Hyderabad, India  |  visualit.in  |  refrly.com', 8.5, false, '0.42 0.48 0.57', 30.0);
  return stream;
}

export function generatePdfBuffer(bodyText, logoPngPath = null, headerNote = '', redactionOptions = null) {
  const pageW = 595.28, pageH = 841.89, marginX = 46.0, marginBottom = 48.0;
  const logoInfo = logoPngPath ? parseRgbPng(logoPngPath) : null;
  const normText = bodyText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const spans = redactionOptions?.nameInfo
    ? findPersonalDetailSpans(normText, redactionOptions.nameInfo, redactionOptions.stats || null)
    : [];
  const lines = wrapTextLinesWithSpans(normText, 86, spans);

  const pages = [];
  let currentPage = [];
  let isFirst = true;
  let y = 785.0;

  for (const item of lines) {
    const lineH = item.kind === 'heading' ? 18.0 : (item.kind === 'blank' ? 8.0 : 13.5);
    if (y - lineH < marginBottom) {
      pages.push({ isFirst, items: currentPage });
      currentPage = [];
      isFirst = false;
      y = 785.0;
    }
    currentPage.push({ y, kind: item.kind, text: item.text, spans: item.spans || [] });
    y -= lineH;
  }
  if (currentPage.length || !pages.length) pages.push({ isFirst, items: currentPage });

  const objects = [];
  const addObj = (bufOrStr) => {
    objects.push(Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(bufOrStr, 'latin1'));
    return objects.length;
  };

  const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

  let logoObjId = null;
  if (logoInfo) {
    const comp = zlib.deflateSync(logoInfo.rgb);
    const hdr = Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${logoInfo.w} /Height ${logoInfo.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${comp.length} >>\nstream\n`,
      'latin1'
    );
    logoObjId = addObj(Buffer.concat([hdr, comp, Buffer.from('\nendstream', 'latin1')]));
  }

  const pagesPlaceholderId = addObj('');
  const pageIds = [];
  const resumePageCount = pages.length;
  const hasCompanyPage = Boolean(logoPngPath);
  const totalPages = resumePageCount + (hasCompanyPage ? 1 : 0);

  pages.forEach((page, idx) => {
    let stream = '';

    for (const entry of page.items) {
      if (entry.kind === 'blank') continue;
      const fontCmd = entry.kind === 'heading' ? '/F2 11.5 Tf' : '/F1 9.5 Tf';
      const normalColor = entry.kind === 'heading' ? '0.04 0.12 0.23 rg' : '0.12 0.16 0.22 rg';
      if (!entry.spans || !entry.spans.length) {
        const txt = escapePdfText(entry.text);
        stream += `BT ${fontCmd} ${normalColor}\n1 0 0 1 ${marginX.toFixed(2)} ${entry.y.toFixed(2)} Tm (${txt}) Tj ET\n`;
      } else {
        // Render line in-place inside a single BT..ET block, switching qualified personal-detail slices to white (1 1 1 rg) matching page background
        stream += `BT ${fontCmd} ${normalColor}\n1 0 0 1 ${marginX.toFixed(2)} ${entry.y.toFixed(2)} Tm\n`;
        let pos = 0;
        for (const sp of entry.spans) {
          if (sp.start > pos) {
            stream += `${normalColor} (${escapePdfText(entry.text.slice(pos, sp.start))}) Tj\n`;
          }
          if (sp.end > sp.start) {
            stream += `1 1 1 rg (${escapePdfText(entry.text.slice(sp.start, sp.end))}) Tj\n`;
          }
          pos = Math.max(pos, sp.end);
        }
        if (pos < entry.text.length) {
          stream += `${normalColor} (${escapePdfText(entry.text.slice(pos))}) Tj\n`;
        }
        stream += `ET\n`;
      }
    }

    const footer = escapePdfText(`TalentLens AI - Visual IT Solutions Pvt Ltd (refrly.com) | Page ${idx + 1} of ${resumePageCount}`);
    stream += `BT /F1 8 Tf 0.45 0.51 0.60 rg\n1 0 0 1 ${marginX.toFixed(2)} 24.00 Tm (${footer}) Tj ET\n`;

    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesPlaceholderId} 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  });

  // Append dedicated Visual IT Solutions Pvt Ltd company page at the end without altering any resume page
  if (hasCompanyPage) {
    const companyStream = buildCompanyPagePdfStream(pageW, pageH, logoInfo, logoObjId ? '/ImLogo' : null);
    const compContentId = addObj(`<< /Length ${Buffer.byteLength(companyStream, 'latin1')} >>\nstream\n${companyStream}endstream`);
    const xobj = logoObjId ? `/XObject << /ImLogo ${logoObjId} 0 R >>` : '';
    pageIds.push(addObj(
      `<< /Type /Page /Parent ${pagesPlaceholderId} 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> ${xobj} >> /Contents ${compContentId} 0 R >>`
    ));
  }

  objects[pagesPlaceholderId - 1] = Buffer.from(
    `<< /Type /Pages /Kids [ ${pageIds.map((id) => `${id} 0 R`).join(' ')} ] /Count ${totalPages} >>`,
    'latin1'
  );
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesPlaceholderId} 0 R >>`);

  const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let byteOffset = chunks[0].length;
  const offsets = [0];

  objects.forEach((objBuf, i) => {
    offsets.push(byteOffset);
    const head = Buffer.from(`${i + 1} 0 obj\n`, 'latin1');
    const tail = Buffer.from('\nendobj\n', 'latin1');
    chunks.push(head, objBuf, tail);
    byteOffset += head.length + objBuf.length + tail.length;
  });

  const xrefPos = byteOffset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

// =============================================================================
// DOCX IN-PLACE BACKGROUND-COLOR-MATCHED INVISIBLE REDACTION
// =============================================================================

const WORD_HIGHLIGHT_HEX = {
  yellow: 'FFFF00', green: '00FF00', cyan: '00FFFF', magenta: 'FF00FF',
  blue: '0000FF', red: 'FF0000', darkblue: '000080', darkcyan: '008080',
  darkgreen: '008000', darkmagenta: '800080', darkred: '800000', darkyellow: '808000',
  darkgray: '808080', lightgray: 'C0C0C0', black: '000000', white: 'FFFFFF',
};

const VML_NAMED_HEX = {
  white: 'FFFFFF', black: '000000', red: 'FF0000', green: '008000', blue: '0000FF',
  yellow: 'FFFF00', cyan: '00FFFF', magenta: 'FF00FF', gray: '808080', grey: '808080',
  silver: 'C0C0C0', navy: '000080', teal: '008080', maroon: '800000', purple: '800080',
  olive: '808000', aqua: '00FFFF', fuchsia: 'FF00FF', lime: '00FF00',
};

function normalizeHex6(val) {
  if (!val) return null;
  const clean = String(val).trim().replace(/^#/, '').toUpperCase();
  if (/^[0-9A-F]{6}$/.test(clean)) return clean;
  if (/^[0-9A-F]{3}$/.test(clean)) return clean.split('').map((c) => c + c).join('');
  return null;
}

function applyTintShadeHex(hex6, tintHex, shadeHex) {
  let r = parseInt(hex6.slice(0, 2), 16);
  let g = parseInt(hex6.slice(2, 4), 16);
  let b = parseInt(hex6.slice(4, 6), 16);
  if (tintHex && /^[0-9A-Fa-f]{2}$/.test(tintHex)) {
    const t = parseInt(tintHex, 16) / 255;
    r = Math.round(r * t + 255 * (1 - t));
    g = Math.round(g * t + 255 * (1 - t));
    b = Math.round(b * t + 255 * (1 - t));
  }
  if (shadeHex && /^[0-9A-Fa-f]{2}$/.test(shadeHex)) {
    const s = parseInt(shadeHex, 16) / 255;
    r = Math.round(r * s);
    g = Math.round(g * s);
    b = Math.round(b * s);
  }
  return [r, g, b].map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0').toUpperCase()).join('');
}

function blendHex(fgHex, bgHex, alpha) {
  const f = [parseInt(fgHex.slice(0, 2), 16), parseInt(fgHex.slice(2, 4), 16), parseInt(fgHex.slice(4, 6), 16)];
  const b = [parseInt(bgHex.slice(0, 2), 16), parseInt(bgHex.slice(2, 4), 16), parseInt(bgHex.slice(4, 6), 16)];
  return [0, 1, 2].map((i) => Math.round(f[i] * alpha + b[i] * (1 - alpha)).toString(16).padStart(2, '0').toUpperCase()).join('');
}

function parseDocxThemeColors(filesMap) {
  const colors = {
    dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6',
    accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5', accent4: 'FFC000',
    accent5: '5B9BD5', accent6: '70AD47', hlink: '0563C1', folHlink: '954F72',
  };
  const themeBuf = filesMap.get('word/theme/theme1.xml');
  if (themeBuf) {
    const xml = themeBuf.toString('utf8');
    const schemeMatch = xml.match(/<a:clrScheme\b[^>]*>([\s\S]*?)<\/a:clrScheme>/i);
    if (schemeMatch) {
      const inner = schemeMatch[1];
      for (const slot of Object.keys(colors)) {
        const slotRe = new RegExp(`<a:${slot}\\b[^>]*>([\\s\\S]*?)<\\/a:${slot}>`, 'i');
        const sm = inner.match(slotRe);
        if (!sm) continue;
        const srgb = sm[1].match(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i);
        const sys = sm[1].match(/<a:sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/i);
        if (srgb) colors[slot] = srgb[1].toUpperCase();
        else if (sys) colors[slot] = sys[1].toUpperCase();
      }
    }
  }
  // Word themeColor / themeFill aliases
  colors.dark1 = colors.dk1;
  colors.light1 = colors.lt1;
  colors.dark2 = colors.dk2;
  colors.light2 = colors.lt2;
  colors.text1 = colors.dk1;
  colors.background1 = colors.lt1;
  colors.text2 = colors.dk2;
  colors.background2 = colors.lt2;
  colors.hyperlink = colors.hlink;
  colors.followedHyperlink = colors.folHlink;
  return colors;
}

function getXmlAttr(tag, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, 'i');
  const m = tag.match(re);
  return m ? m[1] : null;
}

function extractShdHex(xmlFragment, themeColors) {
  if (!xmlFragment) return null;
  const m = xmlFragment.match(/<w:shd\b[^>]*\/?>/i);
  if (!m) return null;
  const tag = m[0];
  const val = (getXmlAttr(tag, 'w:val') || 'clear').toLowerCase();
  if (val === 'nil') return null;

  let fill = normalizeHex6(getXmlAttr(tag, 'w:fill'));
  if (!fill) {
    const themeFill = getXmlAttr(tag, 'w:themeFill');
    if (themeFill && themeColors[themeFill]) {
      fill = applyTintShadeHex(themeColors[themeFill], getXmlAttr(tag, 'w:themeFillTint'), getXmlAttr(tag, 'w:themeFillShade'));
    }
  }
  let color = normalizeHex6(getXmlAttr(tag, 'w:color'));
  if (!color) {
    const themeColor = getXmlAttr(tag, 'w:themeColor');
    if (themeColor && themeColors[themeColor]) {
      color = applyTintShadeHex(themeColors[themeColor], getXmlAttr(tag, 'w:themeTint'), getXmlAttr(tag, 'w:themeShade'));
    }
  }

  if (val === 'solid') return color || fill || null;
  const pct = val.match(/^pct(\d+)$/);
  if (pct) {
    const alpha = Math.max(0, Math.min(100, Number(pct[1]))) / 100;
    return blendHex(color || '000000', fill || 'FFFFFF', alpha);
  }
  return fill || null;
}

function extractHighlightHex(rPrXml) {
  if (!rPrXml) return null;
  const m = rPrXml.match(/<w:highlight\b[^>]*\bw:val="([^"]+)"/i);
  if (!m) return null;
  const key = m[1].toLowerCase();
  if (key === 'none') return null;
  return WORD_HIGHLIGHT_HEX[key] || null;
}

function extractShapeFillHex(xmlFragment, themeColors) {
  if (!xmlFragment) return null;
  const solid = xmlFragment.match(/<a:solidFill\b[^>]*>([\s\S]*?)<\/a:solidFill>/i);
  if (solid) {
    const inner = solid[1];
    const srgb = inner.match(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i);
    if (srgb) return srgb[1].toUpperCase();
    const scheme = inner.match(/<a:schemeClr\b[^>]*\bval="([^"]+)"/i);
    if (scheme && themeColors[scheme[1]]) {
      let hex = themeColors[scheme[1]];
      const lumMod = inner.match(/<a:lumMod\b[^>]*\bval="(\d+)"/i);
      const lumOff = inner.match(/<a:lumOff\b[^>]*\bval="(\d+)"/i);
      if (lumMod || lumOff) {
        const mod = lumMod ? Number(lumMod[1]) / 100000 : 1;
        const off = lumOff ? Number(lumOff[1]) / 100000 : 0;
        const ch = [0, 2, 4].map((o) => {
          const v = parseInt(hex.slice(o, o + 2), 16) / 255;
          return Math.round(Math.max(0, Math.min(1, v * mod + off)) * 255).toString(16).padStart(2, '0').toUpperCase();
        });
        hex = ch.join('');
      }
      return hex;
    }
  }
  return null;
}

function extractVmlFillHex(openTag) {
  const filled = (getXmlAttr(openTag, 'filled') || '').toLowerCase();
  if (filled === 'f' || filled === 'false') return null;
  const fc = getXmlAttr(openTag, 'fillcolor');
  if (!fc) return null;
  const clean = fc.split(/\s+/)[0].trim();
  return normalizeHex6(clean) || VML_NAMED_HEX[clean.toLowerCase()] || null;
}

function parseDocxStylesShading(filesMap, themeColors) {
  const rawStyles = new Map();
  const stylesBuf = filesMap.get('word/styles.xml');
  if (!stylesBuf) return { pStyle: new Map(), rStyle: new Map(), tblStyle: new Map() };
  const xml = stylesBuf.toString('utf8');
  for (const m of xml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const attrs = m[1];
    const body = m[2];
    const id = getXmlAttr(attrs, 'w:styleId');
    const type = (getXmlAttr(attrs, 'w:type') || '').toLowerCase();
    if (!id) continue;
    const basedOnM = body.match(/<w:basedOn\b[^>]*\bw:val="([^"]+)"/i);
    const pPrM = body.match(/<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/i);
    const rPrM = body.match(/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/i);
    const tcPrM = body.match(/<w:tcPr\b[^>]*>([\s\S]*?)<\/w:tcPr>/i);
    const tblPrM = body.match(/<w:tblPr\b[^>]*>([\s\S]*?)<\/w:tblPr>/i);
    rawStyles.set(`${type}:${id}`, {
      type,
      basedOn: basedOnM ? basedOnM[1] : null,
      pBg: extractShdHex(pPrM ? pPrM[1] : '', themeColors),
      rBg: extractHighlightHex(rPrM ? rPrM[1] : '') || extractShdHex(rPrM ? rPrM[1] : '', themeColors),
      tblBg: extractShdHex(tcPrM ? tcPrM[1] : '', themeColors) || extractShdHex(tblPrM ? tblPrM[1] : '', themeColors),
    });
  }
  const resolve = (type, id, field, seen = new Set()) => {
    if (!id || seen.has(id)) return null;
    seen.add(id);
    const entry = rawStyles.get(`${type}:${id}`);
    if (!entry) return null;
    if (entry[field]) return entry[field];
    return entry.basedOn ? resolve(type, entry.basedOn, field, seen) : null;
  };
  const pStyle = new Map(), rStyle = new Map(), tblStyle = new Map();
  for (const [k, entry] of rawStyles) {
    const id = k.slice(entry.type.length + 1);
    if (entry.type === 'paragraph') {
      const bg = resolve('paragraph', id, 'pBg') || resolve('paragraph', id, 'rBg');
      if (bg) pStyle.set(id, bg);
    } else if (entry.type === 'character') {
      const bg = resolve('character', id, 'rBg');
      if (bg) rStyle.set(id, bg);
    } else if (entry.type === 'table') {
      const bg = resolve('table', id, 'tblBg');
      if (bg) tblStyle.set(id, bg);
    }
  }
  return { pStyle, rStyle, tblStyle };
}

function extractDocxPageBackground(docXml, themeColors) {
  const m = docXml.match(/<w:background\b[^>]*\/?>/i);
  if (!m) return 'FFFFFF';
  const tag = m[0];
  const color = normalizeHex6(getXmlAttr(tag, 'w:color'));
  if (color) return color;
  const themeColor = getXmlAttr(tag, 'w:themeColor');
  if (themeColor && themeColors[themeColor]) {
    return applyTintShadeHex(themeColors[themeColor], getXmlAttr(tag, 'w:themeTint'), getXmlAttr(tag, 'w:themeShade'));
  }
  return 'FFFFFF';
}

// Update a run's <w:rPr> so its foreground text matches bgHex and disables underline/strikethrough/textFill without altering font, size, or layout.
function applyInvisibleColorToRPr(existingRPrXml, bgHex) {
  let inner = '';
  if (existingRPrXml) {
    const m = existingRPrXml.match(/^<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>$/);
    inner = m ? m[1] : '';
  }
  // Remove existing color, underline, strike, dstrike, border, and Word 2010+ textFill/textOutline overrides
  inner = inner
    .replace(/<w:color\b[^>]*\/>/g, '')
    .replace(/<w:color\b[^>]*>[\s\S]*?<\/w:color>/g, '')
    .replace(/<w:u\b[^>]*\/>/g, '')
    .replace(/<w:u\b[^>]*>[\s\S]*?<\/w:u>/g, '')
    .replace(/<w:strike\b[^>]*\/>/g, '<w:strike w:val="0"/>')
    .replace(/<w:dstrike\b[^>]*\/>/g, '<w:dstrike w:val="0"/>')
    .replace(/<w:bdr\b[^>]*\/>/g, '<w:bdr w:val="none"/>')
    .replace(/<w14:textFill\b[^>]*>[\s\S]*?<\/w14:textFill>/g, '')
    .replace(/<w14:textOutline\b[^>]*>[\s\S]*?<\/w14:textOutline>/g, '');

  const colorTag = `<w:color w:val="${bgHex}"/>`;
  const uTag = '<w:u w:val="none"/>';

  // Insert <w:color> in schema-compliant position (before spacing/w/kern/position/sz/szCs/highlight/u/effect/bdr/shd/lang)
  const colorAnchor = inner.match(/<w:(?:spacing|w|kern|position|sz|szCs|highlight|u|effect|bdr|shd|fitText|vertAlign|rtl|cs|em|lang|eastAsianLayout|specVanish|oMath)\b/);
  if (colorAnchor) {
    inner = inner.slice(0, colorAnchor.index) + colorTag + inner.slice(colorAnchor.index);
  } else {
    inner += colorTag;
  }

  // Insert <w:u w:val="none"/> in schema-compliant position (before effect/bdr/shd/fitText/vertAlign/rtl/cs/em/lang)
  const uAnchor = inner.match(/<w:(?:effect|bdr|shd|fitText|vertAlign|rtl|cs|em|lang|eastAsianLayout|specVanish|oMath)\b/);
  if (uAnchor) {
    inner = inner.slice(0, uAnchor.index) + uTag + inner.slice(uAnchor.index);
  } else {
    inner += uTag;
  }

  return `<w:rPr>${inner}</w:rPr>`;
}

// Balanced XML scanner that finds top-level direct child elements or all balanced elements of specified tag names.
function scanXmlTagSpans(xml, trackedTags) {
  const trackedSet = new Set(trackedTags);
  const stack = [];
  const results = [];
  const len = xml.length;
  let i = 0;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Find end of tag respecting quoted attribute values
    let gt = lt + 1;
    let quote = null;
    while (gt < len) {
      const ch = xml[gt];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      gt++;
    }
    if (gt >= len) break;

    const rawTag = xml.slice(lt, gt + 1);
    const isClose = rawTag[1] === '/';
    const isSelfClose = !isClose && rawTag[rawTag.length - 2] === '/';
    const nameMatch = rawTag.match(/^<\/?\s*([A-Za-z_][\w:.-]*)/);
    if (nameMatch) {
      const tagName = nameMatch[1];
      if (trackedSet.has(tagName)) {
        if (isClose) {
          for (let s = stack.length - 1; s >= 0; s--) {
            if (stack[s].tag === tagName) {
              const opened = stack.splice(s, 1)[0];
              opened.end = gt + 1;
              opened.closeStart = lt;
              results.push(opened);
              break;
            }
          }
        } else if (isSelfClose) {
          results.push({
            tag: tagName,
            start: lt,
            openEnd: gt + 1,
            closeStart: gt + 1,
            end: gt + 1,
            openTag: rawTag,
            selfClosing: true,
            ancestors: stack.slice(),
          });
        } else {
          stack.push({
            tag: tagName,
            start: lt,
            openEnd: gt + 1,
            openTag: rawTag,
            selfClosing: false,
            ancestors: stack.slice(),
          });
        }
      }
    }
    i = gt + 1;
  }
  return results;
}

// Rebuilds a single <w:r>...</w:r> element, splitting its <w:t> children at exact personal-detail boundaries
// and setting background-matched <w:color> ONLY on the redacted slices while keeping all other formatting/nodes untouched.
function splitRunWithColorRedaction(runXml, tEntries, spans, bgHex) {
  const openMatch = runXml.match(/^(<w:r\b[^>]*>)([\s\S]*)(<\/w:r>)$/);
  if (!openMatch) return runXml;
  const runOpen = openMatch[1];
  const runBody = openMatch[2];
  const runClose = openMatch[3];

  const rPrMatch = runBody.match(/<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>|<w:rPr\b[^>]*\/>/);
  const origRPr = rPrMatch ? rPrMatch[0] : '';
  const bodyWithoutRPr = rPrMatch ? (runBody.slice(0, rPrMatch.index) + runBody.slice(rPrMatch.index + origRPr.length)) : runBody;
  const redactedRPr = applyInvisibleColorToRPr(origRPr, bgHex);

  // Tokenize direct children of <w:r> (specifically <w:t> vs everything else like <w:tab/>, <w:br/>, <w:drawing>, etc.)
  const childTags = scanXmlTagSpans(bodyWithoutRPr, ['w:t']);
  childTags.sort((a, b) => a.start - b.start);

  // Map tEntries in order to the scanned <w:t> elements
  const outRuns = [];
  let cursor = 0;
  let tIdx = 0;

  const pushOriginalFragment = (frag) => {
    if (!frag) return;
    outRuns.push(`${runOpen}${origRPr}${frag}${runClose}`);
  };

  for (const tTag of childTags) {
    if (tTag.start > cursor) {
      pushOriginalFragment(bodyWithoutRPr.slice(cursor, tTag.start));
    }
    const entry = tEntries[tIdx++];
    if (!entry || tTag.selfClosing) {
      pushOriginalFragment(bodyWithoutRPr.slice(tTag.start, tTag.end));
      cursor = tTag.end;
      continue;
    }

    const decoded = entry.decoded;
    const tStart = entry.charStart;
    const tEnd = entry.charEnd;

    // Slice decoded text into visible vs redacted contiguous pieces
    const slices = [];
    let pos = 0;
    for (const sp of spans) {
      const ovStart = Math.max(sp.start, tStart) - tStart;
      const ovEnd = Math.min(sp.end, tEnd) - tStart;
      if (ovEnd <= ovStart) continue;
      if (ovStart > pos) slices.push({ text: decoded.slice(pos, ovStart), redacted: false });
      slices.push({ text: decoded.slice(ovStart, ovEnd), redacted: true });
      pos = ovEnd;
    }
    if (pos < decoded.length) slices.push({ text: decoded.slice(pos), redacted: false });

    for (const sl of slices) {
      if (!sl.text) continue;
      const rPr = sl.redacted ? redactedRPr : origRPr;
      const needsSpace = /^\s|\s$/.test(sl.text) || sl.text.includes('  ');
      const tOpen = needsSpace ? '<w:t xml:space="preserve">' : '<w:t>';
      outRuns.push(`${runOpen}${rPr}${tOpen}${encodeXmlEntities(sl.text)}</w:t>${runClose}`);
    }
    cursor = tTag.end;
  }
  if (cursor < bodyWithoutRPr.length) {
    pushOriginalFragment(bodyWithoutRPr.slice(cursor));
  }

  return outRuns.length ? outRuns.join('') : runXml;
}

function redactWordXmlParagraphs(xml, nameInfo, stats, ctx = null) {
  const themeColors = ctx?.themeColors || {};
  const styles = ctx?.styles || { pStyle: new Map(), rStyle: new Map(), tblStyle: new Map() };
  const pageBg = ctx?.pageBg || 'FFFFFF';

  const elements = scanXmlTagSpans(xml, ['w:tbl', 'w:tc', 'wps:wsp', 'v:shape', 'w:p', 'w:r', 'w:t', 'w:tab', 'w:br', 'w:cr', 'w:del']);

  // Precompute container shading/fill for tables, cells, and shapes
  const containerBg = new Map();
  for (const el of elements) {
    if (el.selfClosing) continue;
    const body = xml.slice(el.openEnd, el.closeStart);
    if (el.tag === 'w:tc') {
      const tcPr = body.match(/<w:tcPr\b[^>]*>([\s\S]*?)<\/w:tcPr>/i);
      const bg = extractShdHex(tcPr ? tcPr[1] : '', themeColors);
      if (bg) containerBg.set(el, bg);
    } else if (el.tag === 'w:tbl') {
      const tblPr = body.match(/<w:tblPr\b[^>]*>([\s\S]*?)<\/w:tblPr>/i);
      let bg = extractShdHex(tblPr ? tblPr[1] : '', themeColors);
      if (!bg && tblPr) {
        const ts = tblPr[1].match(/<w:tblStyle\b[^>]*\bw:val="([^"]+)"/i);
        if (ts && styles.tblStyle.has(ts[1])) bg = styles.tblStyle.get(ts[1]);
      }
      if (bg) containerBg.set(el, bg);
    } else if (el.tag === 'wps:wsp') {
      const spPr = body.match(/<wps:spPr\b[^>]*>([\s\S]*?)<\/wps:spPr>/i);
      const bg = extractShapeFillHex(spPr ? spPr[1] : '', themeColors);
      if (bg) containerBg.set(el, bg);
    } else if (el.tag === 'v:shape') {
      const bg = extractVmlFillHex(el.openTag);
      if (bg) containerBg.set(el, bg);
    }
  }

  // Group direct-scope runs and inline separators under their nearest enclosing <w:p> (excluding <w:del>)
  const paraItems = new Map();
  const runTMap = new Map();
  for (const el of elements) {
    if (el.ancestors.some((a) => a.tag === 'w:del')) continue;
    let nearestP = null;
    for (let i = el.ancestors.length - 1; i >= 0; i--) {
      if (el.ancestors[i].tag === 'w:p') { nearestP = el.ancestors[i]; break; }
    }
    if (!nearestP) continue;
    if (el.tag === 'w:t' && !el.selfClosing) {
      let nearestR = null;
      for (let i = el.ancestors.length - 1; i >= 0; i--) {
        if (el.ancestors[i].tag === 'w:r') { nearestR = el.ancestors[i]; break; }
        if (el.ancestors[i].tag === 'w:p') break;
      }
      if (!nearestR) continue;
      if (!runTMap.has(nearestR)) runTMap.set(nearestR, []);
      const decoded = decodeXmlEntities(xml.slice(el.openEnd, el.closeStart));
      const tEntry = { el, run: nearestR, decoded, charStart: 0, charEnd: 0 };
      runTMap.get(nearestR).push(tEntry);
      if (!paraItems.has(nearestP)) paraItems.set(nearestP, []);
      paraItems.get(nearestP).push({ kind: 't', tEntry, pos: el.start });
    } else if (el.tag === 'w:tab' || el.tag === 'w:br' || el.tag === 'w:cr') {
      if (!paraItems.has(nearestP)) paraItems.set(nearestP, []);
      paraItems.get(nearestP).push({ kind: 'sep', ch: el.tag === 'w:tab' ? '\t' : '\n', pos: el.start });
    }
  }

  // Collect exact <w:r> replacements across all paragraphs
  const replacements = []; // { start, end, replacement }

  for (const [pEl, items] of paraItems.entries()) {
    items.sort((a, b) => a.pos - b.pos);
    let paraText = '';
    for (const it of items) {
      if (it.kind === 't') {
        it.tEntry.charStart = paraText.length;
        paraText += it.tEntry.decoded;
        it.tEntry.charEnd = paraText.length;
      } else {
        paraText += it.ch;
      }
    }
    if (!paraText.trim()) continue;

    const spans = findPersonalDetailSpans(paraText, nameInfo, stats);
    if (!spans.length) continue;

    // Resolve paragraph & enclosing container background color
    const pBody = xml.slice(pEl.openEnd, pEl.closeStart);
    // Extract only the paragraph's own leading <w:pPr>
    const pPrMatch = pBody.match(/^\s*<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/i);
    let pBg = extractShdHex(pPrMatch ? pPrMatch[1] : '', themeColors);
    if (!pBg && pPrMatch) {
      const ps = pPrMatch[1].match(/<w:pStyle\b[^>]*\bw:val="([^"]+)"/i);
      if (ps && styles.pStyle.has(ps[1])) pBg = styles.pStyle.get(ps[1]);
    }
    let inheritedBg = pBg;
    if (!inheritedBg) {
      for (let i = pEl.ancestors.length - 1; i >= 0; i--) {
        const bg = containerBg.get(pEl.ancestors[i]);
        if (bg) { inheritedBg = bg; break; }
      }
    }
    if (!inheritedBg) inheritedBg = pageBg || 'FFFFFF';

    // Find every <w:r> in this paragraph that overlaps at least one personal-detail span
    const affectedRuns = new Set();
    for (const it of items) {
      if (it.kind !== 't') continue;
      const te = it.tEntry;
      if (spans.some((sp) => sp.start < te.charEnd && sp.end > te.charStart)) {
        affectedRuns.add(te.run);
      }
    }

    for (const runEl of affectedRuns) {
      const runXml = xml.slice(runEl.start, runEl.end);
      const rPrM = runXml.match(/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/i);
      let runBg = extractHighlightHex(rPrM ? rPrM[1] : '') || extractShdHex(rPrM ? rPrM[1] : '', themeColors);
      if (!runBg && rPrM) {
        const rs = rPrM[1].match(/<w:rStyle\b[^>]*\bw:val="([^"]+)"/i);
        if (rs && styles.rStyle.has(rs[1])) runBg = styles.rStyle.get(rs[1]);
      }
      const effectiveBg = runBg || inheritedBg;
      const tEntries = (runTMap.get(runEl) || []).sort((a, b) => a.el.start - b.el.start);
      const replacedRun = splitRunWithColorRedaction(runXml, tEntries, spans, effectiveBg);
      if (replacedRun !== runXml) {
        replacements.push({ start: runEl.start, end: runEl.end, replacement: replacedRun });
      }
    }
  }

  if (!replacements.length) return xml;
  // Apply replacements from right to left so byte offsets never shift
  replacements.sort((a, b) => b.start - a.start);
  let out = xml;
  for (const rep of replacements) {
    out = out.slice(0, rep.start) + rep.replacement + out.slice(rep.end);
  }
  return out;
}

// =============================================================================
// PDF IN-PLACE BACKGROUND-COLOR-MATCHED INVISIBLE REDACTION
// =============================================================================

const PDF_GLYPH_TO_CHAR = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%',
  ampersand: '&', quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*',
  plus: '+', comma: ',', hyphen: '-', minus: '-', period: '.', slash: '/',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?', at: '@',
  bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`',
  braceleft: '{', bar: '|', braceright: '}', asciitilde: '~', endash: '-', emdash: '-', bullet: ' ',
};

function undoPngPredictor(rawBuf, columns, predictor) {
  if (predictor < 10 || columns <= 0) return rawBuf;
  const stride = columns + 1;
  const rows = Math.floor(rawBuf.length / stride);
  const out = Buffer.alloc(rows * columns);
  let prev = Buffer.alloc(columns);
  for (let r = 0; r < rows; r++) {
    const filter = rawBuf[r * stride];
    const cur = Buffer.alloc(columns);
    for (let c = 0; c < columns; c++) {
      const x = rawBuf[r * stride + 1 + c];
      const a = c > 0 ? cur[c - 1] : 0;
      const b = prev[c];
      const upLeft = c > 0 ? prev[c - 1] : 0;
      let v = x;
      if (filter === 1) v = (x + a) & 0xFF;
      else if (filter === 2) v = (x + b) & 0xFF;
      else if (filter === 3) v = (x + ((a + b) >> 1)) & 0xFF;
      else if (filter === 4) {
        const p = a + b - upLeft;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - upLeft);
        const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : upLeft);
        v = (x + pr) & 0xFF;
      }
      cur[c] = v;
    }
    cur.copy(out, r * columns);
    prev = cur;
  }
  return out;
}

function readUIntBE(buf, offset, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + buf[offset + i];
  return v;
}

function extractBalancedPdfDict(str, startIdx) {
  const open = str.indexOf('<<', startIdx);
  if (open === -1) return null;
  let depth = 0;
  let i = open;
  while (i < str.length) {
    if (str[i] === '(') {
      i++;
      let pDepth = 1;
      while (i < str.length && pDepth > 0) {
        if (str[i] === '\\') { i += 2; continue; }
        if (str[i] === '(') pDepth++;
        else if (str[i] === ')') pDepth--;
        i++;
      }
      continue;
    }
    if (str[i] === '<' && str[i + 1] === '<') { depth++; i += 2; continue; }
    if (str[i] === '>' && str[i + 1] === '>') {
      depth--;
      i += 2;
      if (depth === 0) return { dict: str.slice(open, i), start: open, end: i };
      continue;
    }
    i++;
  }
  return null;
}

function decodePdfStreamBuf(rawBytes, dictStr) {
  let buf = rawBytes;
  const hasFlate = /\/FlateDecode\b/.test(dictStr);
  const hasAsciiHex = /\/ASCIIHexDecode\b/.test(dictStr);
  const unsupportedFilter = /\/(LZWDecode|ASCII85Decode|RunLengthDecode|CCITTFaxDecode|JBIG2Decode|DCTDecode|JPXDecode|Crypt)\b/.test(dictStr);
  if (unsupportedFilter) return null;
  if (hasAsciiHex) {
    const clean = buf.toString('latin1').replace(/[^0-9A-Fa-f]/g, '');
    buf = Buffer.from(clean.length % 2 ? `${clean}0` : clean, 'hex');
  }
  if (hasFlate) {
    try { buf = zlib.inflateSync(buf); } catch {
      try { buf = zlib.inflateRawSync(buf); } catch { return null; }
    }
    const predM = dictStr.match(/\/Predictor\s+(\d+)/);
    const colM = dictStr.match(/\/Columns\s+(\d+)/);
    if (predM && Number(predM[1]) >= 10) {
      buf = undoPngPredictor(buf, colM ? Number(colM[1]) : 1, Number(predM[1]));
    }
  }
  return buf;
}

function parsePdfDocument(pdfBuffer) {
  const raw = pdfBuffer.toString('latin1');
  const startxrefMatches = [...raw.matchAll(/startxref\s+(\d+)/g)];
  if (!startxrefMatches.length) return null;
  const latestStartXref = Number(startxrefMatches[startxrefMatches.length - 1][1]);

  const objects = new Map(); // objNum -> { type: 1, offset, gen } | { type: 2, objStm, index }
  let trailerDict = '';
  let usesXRefStream = false;
  let maxObjSize = 0;

  const parseXrefAt = (offset, isPrimary, visited = new Set()) => {
    if (!Number.isFinite(offset) || offset < 0 || offset >= raw.length || visited.has(offset)) return;
    visited.add(offset);
    let pos = offset;
    while (pos < raw.length && /\s/.test(raw[pos])) pos++;

    if (raw.startsWith('xref', pos)) {
      let cur = pos + 4;
      while (cur < raw.length) {
        while (cur < raw.length && /\s/.test(raw[cur])) cur++;
        if (raw.startsWith('trailer', cur)) break;
        const hdr = raw.slice(cur, cur + 40).match(/^(\d+)\s+(\d+)/);
        if (!hdr) break;
        const firstNum = Number(hdr[1]);
        const count = Number(hdr[2]);
        cur += hdr[0].length;
        while (cur < raw.length && /[\r\n \t]/.test(raw[cur])) cur++;
        for (let k = 0; k < count; k++) {
          const line = raw.slice(cur, cur + 22);
          const em = line.match(/^(\d{10})\s+(\d{5})\s+([nf])/);
          if (!em) break;
          const objNum = firstNum + k;
          if (!objects.has(objNum) && em[3] === 'n') {
            objects.set(objNum, { type: 1, offset: Number(em[1]), gen: Number(em[2]) });
          }
          cur += em[0].length;
          while (cur < raw.length && (raw[cur] === ' ' || raw[cur] === '\r' || raw[cur] === '\n')) cur++;
        }
      }
      const trIdx = raw.indexOf('trailer', cur);
      if (trIdx !== -1) {
        const d = extractBalancedPdfDict(raw, trIdx);
        if (d) {
          if (isPrimary) trailerDict = d.dict;
          const szM = d.dict.match(/\/Size\s+(\d+)/);
          if (szM) maxObjSize = Math.max(maxObjSize, Number(szM[1]));
          const prevM = d.dict.match(/\/Prev\s+(\d+)/);
          if (prevM) parseXrefAt(Number(prevM[1]), false, visited);
          const xrefStmM = d.dict.match(/\/XRefStm\s+(\d+)/);
          if (xrefStmM) parseXrefAt(Number(xrefStmM[1]), false, visited);
        }
      }
    } else if (/^\d+\s+\d+\s+obj\b/.test(raw.slice(pos, pos + 32))) {
      if (isPrimary) usesXRefStream = true;
      const d = extractBalancedPdfDict(raw, pos);
      if (!d) return;
      if (isPrimary) trailerDict = d.dict;
      const szM = d.dict.match(/\/Size\s+(\d+)/);
      const size = szM ? Number(szM[1]) : 0;
      maxObjSize = Math.max(maxObjSize, size);
      const wM = d.dict.match(/\/W\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s*\]/);
      if (!wM) return;
      const w1 = Number(wM[1]), w2 = Number(wM[2]), w3 = Number(wM[3]);
      const entryLen = w1 + w2 + w3;
      const idxM = d.dict.match(/\/Index\s*\[([\d\s]+)\]/);
      const pairs = idxM ? idxM[1].trim().split(/\s+/).map(Number) : [0, size];

      const stIdx = raw.indexOf('stream', d.end);
      if (stIdx === -1) return;
      let dataStart = stIdx + 6;
      if (raw[dataStart] === '\r' && raw[dataStart + 1] === '\n') dataStart += 2;
      else if (raw[dataStart] === '\n' || raw[dataStart] === '\r') dataStart += 1;
      const lenM = d.dict.match(/\/Length\s+(\d+)/);
      const rawLen = lenM ? Number(lenM[1]) : (raw.indexOf('endstream', dataStart) - dataStart);
      const decoded = decodePdfStreamBuf(pdfBuffer.subarray(dataStart, dataStart + rawLen), d.dict);
      if (decoded) {
        let p = 0;
        for (let pi = 0; pi + 1 < pairs.length; pi += 2) {
          const startObj = pairs[pi], cnt = pairs[pi + 1];
          for (let k = 0; k < cnt && p + entryLen <= decoded.length; k++) {
            const type = w1 === 0 ? 1 : readUIntBE(decoded, p, w1);
            const f2 = w2 > 0 ? readUIntBE(decoded, p + w1, w2) : 0;
            const f3 = w3 > 0 ? readUIntBE(decoded, p + w1 + w2, w3) : 0;
            p += entryLen;
            const objNum = startObj + k;
            if (!objects.has(objNum)) {
              if (type === 1) objects.set(objNum, { type: 1, offset: f2, gen: f3 });
              else if (type === 2) objects.set(objNum, { type: 2, objStm: f2, index: f3 });
            }
          }
        }
      }
      const prevM = d.dict.match(/\/Prev\s+(\d+)/);
      if (prevM) parseXrefAt(Number(prevM[1]), false, visited);
    }
  };

  parseXrefAt(latestStartXref, true);
  if (!trailerDict || /\/Encrypt\b/.test(trailerDict)) return null;
  for (const k of objects.keys()) if (k >= maxObjSize) maxObjSize = k + 1;

  const objStmCache = new Map();

  const getRawTopLevelObj = (objNum) => {
    const info = objects.get(objNum);
    if (!info || info.type !== 1) return null;
    const start = info.offset;
    const hdr = raw.slice(start, start + 48).match(/^\s*(\d+)\s+(\d+)\s+obj\b/);
    if (!hdr) return null;
    const bodyStart = start + hdr[0].length;
    // Check if object starts with a dictionary and has a stream
    let pos = bodyStart;
    while (pos < raw.length && /\s/.test(raw[pos])) pos++;
    if (raw.startsWith('<<', pos)) {
      const d = extractBalancedPdfDict(raw, pos);
      if (d) {
        let afterDict = d.end;
        while (afterDict < raw.length && /\s/.test(raw[afterDict])) afterDict++;
        if (raw.startsWith('stream', afterDict)) {
          let dataStart = afterDict + 6;
          if (raw[dataStart] === '\r' && raw[dataStart + 1] === '\n') dataStart += 2;
          else if (raw[dataStart] === '\n' || raw[dataStart] === '\r') dataStart += 1;
          let streamLen = -1;
          const directLen = d.dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
          if (directLen) {
            streamLen = Number(directLen[1]);
          } else {
            const refLen = d.dict.match(/\/Length\s+(\d+)\s+\d+\s+R/);
            if (refLen) {
              const lenBody = getObjectBody(Number(refLen[1]));
              const lm = lenBody && lenBody.match(/(\d+)/);
              if (lm) streamLen = Number(lm[1]);
            }
          }
          if (streamLen < 0) {
            const es = raw.indexOf('endstream', dataStart);
            streamLen = es !== -1 ? es - dataStart : 0;
          }
          return {
            objNum,
            gen: Number(hdr[2]),
            dict: d.dict,
            isStream: true,
            rawStream: pdfBuffer.subarray(dataStart, dataStart + streamLen),
          };
        }
        const endObj = raw.indexOf('endobj', d.end);
        return { objNum, gen: Number(hdr[2]), dict: d.dict, isStream: false, body: raw.slice(bodyStart, endObj === -1 ? d.end : endObj).trim() };
      }
    }
    const endObj = raw.indexOf('endobj', bodyStart);
    return { objNum, gen: Number(hdr[2]), dict: null, isStream: false, body: raw.slice(bodyStart, endObj === -1 ? bodyStart : endObj).trim() };
  };

  const loadObjStm = (stmNum) => {
    if (objStmCache.has(stmNum)) return objStmCache.get(stmNum);
    const obj = getRawTopLevelObj(stmNum);
    if (!obj || !obj.isStream) { objStmCache.set(stmNum, null); return null; }
    const decoded = decodePdfStreamBuf(obj.rawStream, obj.dict);
    if (!decoded) { objStmCache.set(stmNum, null); return null; }
    const nM = obj.dict.match(/\/N\s+(\d+)/);
    const firstM = obj.dict.match(/\/First\s+(\d+)/);
    if (!nM || !firstM) { objStmCache.set(stmNum, null); return null; }
    const n = Number(nM[1]), first = Number(firstM[1]);
    const txt = decoded.toString('latin1');
    const nums = txt.slice(0, first).trim().split(/\s+/).map(Number);
    const entries = [];
    for (let i = 0; i < n && i * 2 + 1 < nums.length; i++) {
      entries.push({ objNum: nums[i * 2], relOff: nums[i * 2 + 1] });
    }
    const map = new Map();
    for (let i = 0; i < entries.length; i++) {
      const s = first + entries[i].relOff;
      const e = i + 1 < entries.length ? first + entries[i + 1].relOff : txt.length;
      map.set(entries[i].objNum, txt.slice(s, e).trim());
    }
    objStmCache.set(stmNum, map);
    return map;
  };

  const getObjectBody = (objNum) => {
    const info = objects.get(objNum);
    if (!info) return null;
    if (info.type === 1) {
      const obj = getRawTopLevelObj(objNum);
      return obj ? (obj.isStream ? obj.dict : obj.body) : null;
    }
    const map = loadObjStm(info.objStm);
    return map ? (map.get(objNum) || null) : null;
  };

  const getStreamDecoded = (objNum) => {
    const obj = getRawTopLevelObj(objNum);
    if (!obj || !obj.isStream) return null;
    const decoded = decodePdfStreamBuf(obj.rawStream, obj.dict);
    if (!decoded) return null;
    return { objNum, gen: obj.gen, dict: obj.dict, buffer: decoded, text: decoded.toString('latin1') };
  };

  const resolveValue = (str) => {
    if (!str) return null;
    const trimmed = str.trim();
    const refM = trimmed.match(/^(\d+)\s+\d+\s+R$/);
    if (refM) return getObjectBody(Number(refM[1]));
    return trimmed;
  };

  // Extract a dictionary entry's raw value (ref, inline dict, inline array, name, number)
  const getDictEntry = (dictStr, keyName) => {
    if (!dictStr) return null;
    // Strip outer << >>
    const inner = dictStr.trim().startsWith('<<') ? dictStr.trim().slice(2, -2) : dictStr;
    // Scan top-level entries inside inner (depth 0)
    let i = 0;
    let dictDepth = 0, arrDepth = 0;
    const target = `/${keyName}`;
    while (i < inner.length) {
      const ch = inner[i];
      if (ch === '(') {
        i++;
        let pd = 1;
        while (i < inner.length && pd > 0) {
          if (inner[i] === '\\') { i += 2; continue; }
          if (inner[i] === '(') pd++;
          else if (inner[i] === ')') pd--;
          i++;
        }
        continue;
      }
      if (ch === '<' && inner[i + 1] === '<') { dictDepth++; i += 2; continue; }
      if (ch === '>' && inner[i + 1] === '>') { dictDepth--; i += 2; continue; }
      if (ch === '[') { arrDepth++; i++; continue; }
      if (ch === ']') { arrDepth--; i++; continue; }
      if (dictDepth === 0 && arrDepth === 0 && inner.startsWith(target, i)) {
        const nextCh = inner[i + target.length] || ' ';
        if (/[\s/<\[(\[]/.test(nextCh)) {
          let vStart = i + target.length;
          while (vStart < inner.length && /\s/.test(inner[vStart])) vStart++;
          if (inner.startsWith('<<', vStart)) {
            const sub = extractBalancedPdfDict(inner, vStart);
            return sub ? sub.dict : null;
          }
          if (inner[vStart] === '[') {
            let ad = 0, j = vStart;
            while (j < inner.length) {
              if (inner[j] === '(') {
                j++;
                let pd = 1;
                while (j < inner.length && pd > 0) {
                  if (inner[j] === '\\') { j += 2; continue; }
                  if (inner[j] === '(') pd++;
                  else if (inner[j] === ')') pd--;
                  j++;
                }
                continue;
              }
              if (inner[j] === '[') ad++;
              else if (inner[j] === ']') { ad--; if (ad === 0) return inner.slice(vStart, j + 1); }
              j++;
            }
            return null;
          }
          const refM = inner.slice(vStart, vStart + 32).match(/^(\d+\s+\d+\s+R)\b/);
          if (refM) return refM[1];
          const tokM = inner.slice(vStart, vStart + 64).match(/^(\/?[^\s/<>\[\]()]+)/);
          return tokM ? tokM[1] : null;
        }
      }
      i++;
    }
    return null;
  };

  return {
    raw, pdfBuffer, latestStartXref, usesXRefStream, trailerDict, maxObjSize, objects,
    getObjectBody, getStreamDecoded, resolveValue, getDictEntry,
  };
}

function setPdfDictEntry(dictStr, keyName, newValue) {
  const trimmed = String(dictStr || '<< >>').trim();
  const hasOuter = trimmed.startsWith('<<') && trimmed.endsWith('>>');
  const inner = hasOuter ? trimmed.slice(2, -2) : trimmed;
  let i = 0;
  let dictDepth = 0, arrDepth = 0;
  const target = `/${keyName}`;

  while (i < inner.length) {
    const ch = inner[i];
    if (ch === '(') {
      i++;
      let pd = 1;
      while (i < inner.length && pd > 0) {
        if (inner[i] === '\\') { i += 2; continue; }
        if (inner[i] === '(') pd++;
        else if (inner[i] === ')') pd--;
        i++;
      }
      continue;
    }
    if (ch === '<' && inner[i + 1] === '<') { dictDepth++; i += 2; continue; }
    if (ch === '>' && inner[i + 1] === '>') { dictDepth--; i += 2; continue; }
    if (ch === '[') { arrDepth++; i++; continue; }
    if (ch === ']') { arrDepth--; i++; continue; }

    if (dictDepth === 0 && arrDepth === 0 && inner.startsWith(target, i)) {
      const nextCh = inner[i + target.length] || ' ';
      if (/[\s/<\[(\[]/.test(nextCh)) {
        let vStart = i + target.length;
        while (vStart < inner.length && /\s/.test(inner[vStart])) vStart++;
        let vEnd = vStart;
        if (inner.startsWith('<<', vStart)) {
          const sub = extractBalancedPdfDict(inner, vStart);
          if (sub) vEnd = sub.end;
        } else if (inner[vStart] === '[') {
          let ad = 0, j = vStart;
          while (j < inner.length) {
            if (inner[j] === '(') {
              j++;
              let pd = 1;
              while (j < inner.length && pd > 0) {
                if (inner[j] === '\\') { j += 2; continue; }
                if (inner[j] === '(') pd++;
                else if (inner[j] === ')') pd--;
                j++;
              }
              continue;
            }
            if (inner[j] === '[') ad++;
            else if (inner[j] === ']') { ad--; if (ad === 0) { vEnd = j + 1; break; } }
            j++;
          }
        } else if (inner[vStart] === '(') {
          let j = vStart + 1, pd = 1;
          while (j < inner.length && pd > 0) {
            if (inner[j] === '\\') { j += 2; continue; }
            if (inner[j] === '(') pd++;
            else if (inner[j] === ')') pd--;
            j++;
          }
          vEnd = j;
        } else {
          const refM = inner.slice(vStart, vStart + 40).match(/^(\d+\s+\d+\s+R)\b/);
          if (refM) vEnd = vStart + refM[1].length;
          else {
            const tokM = inner.slice(vStart, vStart + 64).match(/^(\/?[^\s/<>\[\]()]+)/);
            if (tokM) vEnd = vStart + tokM[1].length;
          }
        }
        const updatedInner = `${inner.slice(0, i)}/${keyName} ${newValue}${inner.slice(vEnd)}`;
        return hasOuter ? `<<${updatedInner}>>` : updatedInner;
      }
    }
    i++;
  }

  const updatedInner = `${inner.trimEnd()} /${keyName} ${newValue} `;
  return hasOuter ? `<<${updatedInner}>>` : updatedInner;
}

function parsePdfToUnicodeCMap(cmapText) {
  let codeBytes = 2;
  const csM = cmapText.match(/begincodespacerange([\s\S]*?)endcodespacerange/);
  if (csM) {
    const firstHex = csM[1].match(/<([0-9A-Fa-f]+)>/);
    if (firstHex) codeBytes = Math.max(1, Math.floor(firstHex[1].length / 2));
  }
  const map = new Map();
  const hexToUnicode = (hex) => {
    let s = '';
    for (let i = 0; i + 3 < hex.length; i += 4) {
      s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    }
    if (!s && hex.length >= 2) s = String.fromCharCode(parseInt(hex, 16));
    return s;
  };
  for (const blk of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(pair[1].toUpperCase(), hexToUnicode(pair[2]));
    }
  }
  for (const blk of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    // Array form: <start> <end> [ <u1> <u2> ... ]
    for (const row of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/g)) {
      const start = parseInt(row[1], 16);
      const end = parseInt(row[2], 16);
      const width = row[1].length;
      const targets = [...row[3].matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => m[1]);
      for (let c = start, idx = 0; c <= end && idx < targets.length; c++, idx++) {
        map.set(c.toString(16).toUpperCase().padStart(width, '0'), hexToUnicode(targets[idx]));
      }
    }
    // Simple range form: <start> <end> <dstStart>
    for (const row of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const start = parseInt(row[1], 16);
      const end = parseInt(row[2], 16);
      const width = row[1].length;
      let dst = parseInt(row[3], 16);
      for (let c = start; c <= end; c++, dst++) {
        map.set(c.toString(16).toUpperCase().padStart(width, '0'), String.fromCharCode(dst));
      }
    }
  }
  return { codeBytes, map };
}

function buildFontDecoder(pdfDoc, fontRefOrDict) {
  const dict = pdfDoc.resolveValue(fontRefOrDict);
  if (!dict) return { codeBytes: 1, map: null, diffMap: null };

  const toUniEntry = pdfDoc.getDictEntry(dict, 'ToUnicode');
  if (toUniEntry) {
    const refM = toUniEntry.match(/^(\d+)\s+\d+\s+R$/);
    if (refM) {
      const st = pdfDoc.getStreamDecoded(Number(refM[1]));
      if (st) return { ...parsePdfToUnicodeCMap(st.text), diffMap: null };
    }
  }

  let codeBytes = 1;
  if (/\/Subtype\s*\/Type0\b/.test(dict) && /\/Identity-[HV]\b/.test(dict)) codeBytes = 2;

  let diffMap = null;
  const encEntry = pdfDoc.getDictEntry(dict, 'Encoding');
  if (encEntry) {
    const encDict = pdfDoc.resolveValue(encEntry);
    if (encDict && encDict.includes('/Differences')) {
      const diffEntry = pdfDoc.getDictEntry(encDict, 'Differences');
      if (diffEntry) {
        diffMap = new Map();
        let code = 0;
        for (const tok of diffEntry.slice(1, -1).matchAll(/(\d+)|\/([A-Za-z0-9._-]+)/g)) {
          if (tok[1] !== undefined) {
            code = Number(tok[1]);
          } else if (tok[2]) {
            const name = tok[2];
            if (name.length === 1) diffMap.set(code, name);
            else if (PDF_GLYPH_TO_CHAR[name]) diffMap.set(code, PDF_GLYPH_TO_CHAR[name]);
            code++;
          }
        }
      }
    }
  }

  return { codeBytes, map: null, diffMap };
}

function parsePdfLiteralBytes(litToken) {
  // litToken starts with '(' and ends with ')'
  const bytes = [];
  let i = 1;
  const end = litToken.length - 1;
  while (i < end) {
    const ch = litToken[i];
    if (ch === '\\') {
      i++;
      if (i >= end) break;
      const n = litToken[i];
      if (n === 'n') { bytes.push(10); i++; }
      else if (n === 'r') { bytes.push(13); i++; }
      else if (n === 't') { bytes.push(9); i++; }
      else if (n === 'b') { bytes.push(8); i++; }
      else if (n === 'f') { bytes.push(12); i++; }
      else if (n === '\r') { i++; if (litToken[i] === '\n') i++; }
      else if (n === '\n') { i++; }
      else if (n >= '0' && n <= '7') {
        let oct = n;
        i++;
        if (i < end && litToken[i] >= '0' && litToken[i] <= '7') { oct += litToken[i++]; }
        if (i < end && litToken[i] >= '0' && litToken[i] <= '7') { oct += litToken[i++]; }
        bytes.push(parseInt(oct, 8) & 0xFF);
      } else {
        bytes.push(litToken.charCodeAt(i) & 0xFF);
        i++;
      }
    } else {
      bytes.push(litToken.charCodeAt(i) & 0xFF);
      i++;
    }
  }
  return bytes;
}

function encodePdfLiteralBytes(bytes) {
  let out = '(';
  for (const b of bytes) {
    if (b === 0x28) out += '\\(';
    else if (b === 0x29) out += '\\)';
    else if (b === 0x5C) out += '\\\\';
    else if (b === 0x0A) out += '\\n';
    else if (b === 0x0D) out += '\\r';
    else if (b === 0x09) out += '\\t';
    else if (b < 0x20 || b > 0x7E) out += `\\${b.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(b);
  }
  return out + ')';
}

function decodePdfStringToGlyphs(token, fontDecoder) {
  const isHex = token.type === 'hex';
  let bytes;
  if (isHex) {
    const clean = token.raw.slice(1, -1).replace(/\s+/g, '');
    const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
    bytes = [];
    for (let i = 0; i < padded.length; i += 2) bytes.push(parseInt(padded.slice(i, i + 2), 16));
  } else {
    bytes = parsePdfLiteralBytes(token.raw);
  }
  const step = fontDecoder?.codeBytes === 2 && bytes.length >= 2 ? 2 : 1;
  const glyphs = [];
  for (let i = 0; i < bytes.length; i += step) {
    const unitBytes = bytes.slice(i, i + step);
    const hexKey = unitBytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
    let text = '';
    if (fontDecoder?.map && fontDecoder.map.has(hexKey)) {
      text = fontDecoder.map.get(hexKey);
    } else if (step === 1 && fontDecoder?.diffMap && fontDecoder.diffMap.has(unitBytes[0])) {
      text = fontDecoder.diffMap.get(unitBytes[0]);
    } else if (step === 1) {
      const b = unitBytes[0];
      text = (b >= 0x20 && b <= 0x7E) ? String.fromCharCode(b) : '';
    } else {
      const code = (unitBytes[0] << 8) | (unitBytes[1] || 0);
      text = (code >= 0x20 && code <= 0x7E) ? String.fromCharCode(code) : '';
    }
    glyphs.push({ isHex, bytes: unitBytes, text, redacted: false });
  }
  return glyphs;
}

function tokenizePdfContentStream(stream) {
  const tokens = [];
  const len = stream.length;
  let i = 0;
  const isDelim = (c) => c === '(' || c === ')' || c === '<' || c === '>' || c === '[' || c === ']' || c === '{' || c === '}' || c === '/' || c === '%';

  while (i < len) {
    const ch = stream[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '%') {
      while (i < len && stream[i] !== '\n' && stream[i] !== '\r') i++;
      continue;
    }
    const start = i;
    if (ch === '(') {
      i++;
      let depth = 1;
      while (i < len && depth > 0) {
        if (stream[i] === '\\') { i += 2; continue; }
        if (stream[i] === '(') depth++;
        else if (stream[i] === ')') depth--;
        i++;
      }
      tokens.push({ type: 'str', raw: stream.slice(start, i), start, end: i });
      continue;
    }
    if (ch === '<') {
      if (stream[i + 1] === '<') {
        let depth = 0;
        while (i < len) {
          if (stream[i] === '(') {
            i++;
            let pd = 1;
            while (i < len && pd > 0) {
              if (stream[i] === '\\') { i += 2; continue; }
              if (stream[i] === '(') pd++;
              else if (stream[i] === ')') pd--;
              i++;
            }
            continue;
          }
          if (stream[i] === '<' && stream[i + 1] === '<') { depth++; i += 2; continue; }
          if (stream[i] === '>' && stream[i + 1] === '>') { depth--; i += 2; if (depth === 0) break; continue; }
          i++;
        }
        tokens.push({ type: 'dict', raw: stream.slice(start, i), start, end: i });
      } else {
        i++;
        while (i < len && stream[i] !== '>') i++;
        if (i < len) i++;
        tokens.push({ type: 'hex', raw: stream.slice(start, i), start, end: i });
      }
      continue;
    }
    if (ch === '[') {
      i++;
      const items = [];
      while (i < len) {
        while (i < len && /\s/.test(stream[i])) i++;
        if (i >= len) break;
        if (stream[i] === ']') { i++; break; }
        const s = i;
        if (stream[i] === '(') {
          i++;
          let pd = 1;
          while (i < len && pd > 0) {
            if (stream[i] === '\\') { i += 2; continue; }
            if (stream[i] === '(') pd++;
            else if (stream[i] === ')') pd--;
            i++;
          }
          items.push({ type: 'str', raw: stream.slice(s, i), start: s, end: i });
        } else if (stream[i] === '<') {
          i++;
          while (i < len && stream[i] !== '>') i++;
          if (i < len) i++;
          items.push({ type: 'hex', raw: stream.slice(s, i), start: s, end: i });
        } else if (stream[i] === '%') {
          while (i < len && stream[i] !== '\n' && stream[i] !== '\r') i++;
        } else {
          while (i < len && !/\s/.test(stream[i]) && !isDelim(stream[i])) i++;
          const rawTok = stream.slice(s, i);
          if (rawTok) items.push({ type: 'num', raw: rawTok, val: Number(rawTok), start: s, end: i });
          else i++;
        }
      }
      tokens.push({ type: 'arr', items, raw: stream.slice(start, i), start, end: i });
      continue;
    }
    if (ch === '/') {
      i++;
      while (i < len && !/\s/.test(stream[i]) && !isDelim(stream[i])) i++;
      tokens.push({ type: 'name', raw: stream.slice(start, i), start, end: i });
      continue;
    }
    while (i < len && !/\s/.test(stream[i]) && !isDelim(stream[i])) i++;
    const word = stream.slice(start, i);
    if (!word) { i++; continue; }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      tokens.push({ type: 'num', raw: word, val: Number(word), start, end: i });
    } else {
      tokens.push({ type: 'op', raw: word, start, end: i });
    }
  }
  return tokens;
}

function mulMat(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

function applyMat(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function cmykToRgb(c, m, y, k) {
  return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
}

function fmtPdfRgb(rgb) {
  return rgb.map((v) => Math.max(0, Math.min(1, v)).toFixed(4)).join(' ');
}

function findLocalPdfBackgroundRgb(filledRects, px, py, fontSize) {
  const probeY = [py, py + fontSize * 0.35, py - fontSize * 0.35];
  for (let i = filledRects.length - 1; i >= 0; i--) {
    const r = filledRects[i];
    if (px >= r.minX - 2 && px <= r.maxX + 2) {
      for (const y of probeY) {
        if (y >= r.minY - 2 && y <= r.maxY + 2) return r.rgb;
      }
    }
  }
  return [1, 1, 1];
}

function clonePdfGState(gs) {
  return {
    ctm: gs.ctm.slice(),
    fillRgb: gs.fillRgb.slice(),
    strokeRgb: gs.strokeRgb.slice(),
    fillOp: gs.fillOp,
    strokeOp: gs.strokeOp,
    fillCs: gs.fillCs,
    strokeCs: gs.strokeCs,
    fontName: gs.fontName,
    fontSize: gs.fontSize,
    leading: gs.leading,
  };
}

function createInitialPdfGState() {
  return {
    ctm: [1, 0, 0, 1, 0, 0],
    fillRgb: [0, 0, 0],
    strokeRgb: [0, 0, 0],
    fillOp: '0 g',
    strokeOp: '0 G',
    fillCs: '/DeviceGray',
    strokeCs: '/DeviceGray',
    fontName: '',
    fontSize: 10,
    leading: 0,
  };
}

function parsePdfStreamTextOps(streamText, fontDecoders, stateRef, filledRects) {
  const tokens = tokenizePdfContentStream(streamText);
  const stack = [];
  let gs = stateRef.gs;
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = [1, 0, 0, 1, 0, 0];
  let pathPts = [];
  const operands = [];
  const textOps = [];

  for (const tok of tokens) {
    if (tok.type !== 'op') {
      operands.push(tok);
      continue;
    }
    const op = tok.raw;
    const nums = () => operands.filter((o) => o.type === 'num').map((o) => o.val);

    if (op === 'q') {
      stack.push(clonePdfGState(gs));
    } else if (op === 'Q') {
      if (stack.length) gs = stack.pop();
    } else if (op === 'cm') {
      const n = nums();
      if (n.length >= 6) gs.ctm = mulMat(n.slice(-6), gs.ctm);
    } else if (op === 'g') {
      const n = nums();
      if (n.length >= 1) {
        const v = n[n.length - 1];
        gs.fillCs = '/DeviceGray';
        gs.fillRgb = [v, v, v];
        gs.fillOp = `${v} g`;
      }
    } else if (op === 'G') {
      const n = nums();
      if (n.length >= 1) {
        const v = n[n.length - 1];
        gs.strokeCs = '/DeviceGray';
        gs.strokeRgb = [v, v, v];
        gs.strokeOp = `${v} G`;
      }
    } else if (op === 'rg') {
      const n = nums();
      if (n.length >= 3) {
        const c = n.slice(-3);
        gs.fillCs = '/DeviceRGB';
        gs.fillRgb = c;
        gs.fillOp = `${c[0]} ${c[1]} ${c[2]} rg`;
      }
    } else if (op === 'RG') {
      const n = nums();
      if (n.length >= 3) {
        const c = n.slice(-3);
        gs.strokeCs = '/DeviceRGB';
        gs.strokeRgb = c;
        gs.strokeOp = `${c[0]} ${c[1]} ${c[2]} RG`;
      }
    } else if (op === 'k') {
      const n = nums();
      if (n.length >= 4) {
        const c = n.slice(-4);
        gs.fillCs = '/DeviceCMYK';
        gs.fillRgb = cmykToRgb(c[0], c[1], c[2], c[3]);
        gs.fillOp = `${c[0]} ${c[1]} ${c[2]} ${c[3]} k`;
      }
    } else if (op === 'K') {
      const n = nums();
      if (n.length >= 4) {
        const c = n.slice(-4);
        gs.strokeCs = '/DeviceCMYK';
        gs.strokeRgb = cmykToRgb(c[0], c[1], c[2], c[3]);
        gs.strokeOp = `${c[0]} ${c[1]} ${c[2]} ${c[3]} K`;
      }
    } else if (op === 'cs') {
      const nm = operands.find((o) => o.type === 'name');
      if (nm) gs.fillCs = nm.raw;
    } else if (op === 'CS') {
      const nm = operands.find((o) => o.type === 'name');
      if (nm) gs.strokeCs = nm.raw;
    } else if (op === 'sc' || op === 'scn') {
      const rawArgs = operands.map((o) => o.raw).join(' ');
      const n = nums();
      if (n.length === 1) gs.fillRgb = [n[0], n[0], n[0]];
      else if (n.length === 3) gs.fillRgb = n;
      else if (n.length === 4) gs.fillRgb = cmykToRgb(n[0], n[1], n[2], n[3]);
      if (rawArgs) gs.fillOp = `${gs.fillCs} cs ${rawArgs} ${op}`;
    } else if (op === 'SC' || op === 'SCN') {
      const rawArgs = operands.map((o) => o.raw).join(' ');
      const n = nums();
      if (n.length === 1) gs.strokeRgb = [n[0], n[0], n[0]];
      else if (n.length === 3) gs.strokeRgb = n;
      else if (n.length === 4) gs.strokeRgb = cmykToRgb(n[0], n[1], n[2], n[3]);
      if (rawArgs) gs.strokeOp = `${gs.strokeCs} CS ${rawArgs} ${op}`;
    } else if (op === 're') {
      const n = nums();
      if (n.length >= 4) {
        const [x, y, w, h] = n.slice(-4);
        pathPts.push(
          applyMat(gs.ctm, x, y),
          applyMat(gs.ctm, x + w, y),
          applyMat(gs.ctm, x + w, y + h),
          applyMat(gs.ctm, x, y + h)
        );
      }
    } else if (op === 'm' || op === 'l') {
      const n = nums();
      if (n.length >= 2) pathPts.push(applyMat(gs.ctm, n[n.length - 2], n[n.length - 1]));
    } else if (op === 'c' || op === 'v' || op === 'y') {
      const n = nums();
      if (n.length >= 2) pathPts.push(applyMat(gs.ctm, n[n.length - 2], n[n.length - 1]));
    } else if (op === 'f' || op === 'F' || op === 'f*' || op === 'B' || op === 'B*' || op === 'b' || op === 'b*') {
      if (pathPts.length >= 2) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [px, py] of pathPts) {
          if (px < minX) minX = px;
          if (py < minY) minY = py;
          if (px > maxX) maxX = px;
          if (py > maxY) maxY = py;
        }
        // Record filled background regions while ignoring thin divider rules / underlines
        if ((maxX - minX) > 10 && (maxY - minY) > 8) {
          filledRects.push({ minX, minY, maxX, maxY, rgb: gs.fillRgb.slice() });
        }
      }
      pathPts = [];
    } else if (op === 'S' || op === 's' || op === 'n') {
      pathPts = [];
    } else if (op === 'BT') {
      tm = [1, 0, 0, 1, 0, 0];
      tlm = [1, 0, 0, 1, 0, 0];
    } else if (op === 'Tf') {
      const nm = operands.find((o) => o.type === 'name');
      const n = nums();
      if (nm) gs.fontName = nm.raw;
      if (n.length) gs.fontSize = Math.abs(n[n.length - 1]) || 10;
    } else if (op === 'TL') {
      const n = nums();
      if (n.length) gs.leading = n[n.length - 1];
    } else if (op === 'Tm') {
      const n = nums();
      if (n.length >= 6) {
        tm = n.slice(-6);
        tlm = tm.slice();
      }
    } else if (op === 'Td' || op === 'TD') {
      const n = nums();
      if (n.length >= 2) {
        const [tx, ty] = n.slice(-2);
        if (op === 'TD') gs.leading = -ty;
        tlm = mulMat([1, 0, 0, 1, tx, ty], tlm);
        tm = tlm.slice();
      }
    } else if (op === 'T*') {
      tlm = mulMat([1, 0, 0, 1, 0, -gs.leading], tlm);
      tm = tlm.slice();
    } else if (op === 'Tj' || op === 'TJ' || op === "'" || op === '"') {
      if (op === "'" || op === '"') {
        tlm = mulMat([1, 0, 0, 1, 0, -gs.leading], tlm);
        tm = tlm.slice();
      }
      if (operands.length) {
        const opStart = operands[0].start;
        const opEnd = tok.end;
        const decoder = fontDecoders.get(gs.fontName) || { codeBytes: 1, map: null, diffMap: null };
        const [pageX, pageY] = applyMat(gs.ctm, tm[4], tm[5]);
        const effScale = Math.hypot(gs.ctm[0], gs.ctm[1]) * Math.hypot(tm[0], tm[1]);
        const effFontSize = Math.max(4, gs.fontSize * (effScale || 1));
        const bgRgb = findLocalPdfBackgroundRgb(filledRects, pageX, pageY, effFontSize);

        const elements = [];
        if (op === 'TJ') {
          const arrTok = operands[operands.length - 1];
          if (arrTok && arrTok.type === 'arr') {
            for (const item of arrTok.items) {
              if (item.type === 'str' || item.type === 'hex') {
                const glyphs = decodePdfStringToGlyphs(item, decoder);
                for (const g of glyphs) elements.push({ kind: 'glyph', ...g });
              } else if (item.type === 'num') {
                elements.push({ kind: 'kern', raw: item.raw, val: item.val });
              }
            }
          }
        } else {
          const strTok = operands[operands.length - 1];
          if (strTok && (strTok.type === 'str' || strTok.type === 'hex')) {
            const glyphs = decodePdfStringToGlyphs(strTok, decoder);
            for (const g of glyphs) elements.push({ kind: 'glyph', ...g });
          }
        }

        if (elements.length) {
          textOps.push({
            op,
            opStart,
            opEnd,
            quoteArgs: op === '"' ? operands.slice(0, 2).map((o) => o.raw) : null,
            pageX,
            pageY,
            effFontSize,
            bgRgb,
            fillOp: gs.fillOp,
            strokeOp: gs.strokeOp,
            elements,
          });
        }
      }
    }

    operands.length = 0;
  }

  stateRef.gs = gs;
  return textOps;
}

function groupPdfTextOpsIntoLines(textOps) {
  const lines = [];
  let curLine = null;
  for (const op of textOps) {
    const tol = Math.max(2.5, op.effFontSize * 0.25);
    if (!curLine || Math.abs(op.pageY - curLine.pageY) > tol) {
      curLine = { pageY: op.pageY, ops: [op] };
      lines.push(curLine);
    } else {
      curLine.ops.push(op);
    }
  }
  return lines;
}

function buildPdfLineTextAndMap(lineOps) {
  let text = '';
  const charOwners = []; // parallel to text: glyph object or null (virtual space)
  for (let oi = 0; oi < lineOps.length; oi++) {
    const op = lineOps[oi];
    if (oi > 0 && text.length > 0 && !/\s$/.test(text)) {
      const prev = lineOps[oi - 1];
      if (Math.abs(op.pageX - prev.pageX) > Math.max(2, op.effFontSize * 0.18)) {
        text += ' ';
        charOwners.push(null);
      }
    }
    for (const el of op.elements) {
      if (el.kind === 'kern') {
        if (el.val < -160 && text.length > 0 && !/\s$/.test(text)) {
          text += ' ';
          charOwners.push(null);
        }
      } else if (el.kind === 'glyph' && el.text) {
        for (let ci = 0; ci < el.text.length; ci++) {
          text += el.text[ci];
          charOwners.push(el);
        }
      }
    }
  }
  return { text, charOwners };
}

function serializePdfElements(elements, preferArray) {
  const emitRun = (glyphs) => {
    if (!glyphs.length) return '';
    if (glyphs[0].isHex) {
      const hex = glyphs.map((g) => g.bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('')).join('');
      return `<${hex}>`;
    }
    const allBytes = [];
    for (const g of glyphs) allBytes.push(...g.bytes);
    return encodePdfLiteralBytes(allBytes);
  };

  if (!preferArray && elements.every((e) => e.kind === 'glyph')) {
    // Group by isHex homogeneity
    const allSame = elements.every((e) => e.isHex === elements[0].isHex);
    if (allSame) return `${emitRun(elements)} Tj`;
  }

  const parts = [];
  let buf = [];
  const flushBuf = () => {
    if (!buf.length) return;
    parts.push(emitRun(buf));
    buf = [];
  };
  for (const el of elements) {
    if (el.kind === 'kern') {
      flushBuf();
      parts.push(el.raw);
    } else {
      if (buf.length && buf[0].isHex !== el.isHex) flushBuf();
      buf.push(el);
    }
  }
  flushBuf();
  return `[${parts.join('')}] TJ`;
}

function rewritePdfTextOpWithBgColor(op) {
  // Partition op.elements into contiguous visible vs redacted slices while preserving exact kerning order
  const slices = [];
  let cur = null;
  for (const el of op.elements) {
    if (el.kind === 'kern') {
      if (!cur) {
        cur = { redacted: false, elements: [] };
        slices.push(cur);
      }
      cur.elements.push(el);
    } else {
      if (!cur || cur.redacted !== el.redacted) {
        cur = { redacted: el.redacted, elements: [el] };
        slices.push(cur);
      } else {
        cur.elements.push(el);
      }
    }
  }

  const bgStr = fmtPdfRgb(op.bgRgb);
  const preferArray = op.op === 'TJ';
  const out = [];
  if (op.op === "'") out.push('T*');
  else if (op.op === '"' && op.quoteArgs?.length >= 2) out.push(`${op.quoteArgs[0]} Tw ${op.quoteArgs[1]} Tc T*`);

  for (const sl of slices) {
    const rendered = serializePdfElements(sl.elements, preferArray);
    if (sl.redacted) {
      out.push(`${bgStr} rg ${bgStr} RG ${rendered} ${op.fillOp} ${op.strokeOp}`);
    } else {
      out.push(rendered);
    }
  }
  return out.join('\n');
}

function collectPdfPages(pdfDoc) {
  const rootEntry = pdfDoc.getDictEntry(pdfDoc.trailerDict, 'Root');
  if (!rootEntry) return [];
  const catalogDict = pdfDoc.resolveValue(rootEntry);
  if (!catalogDict) return [];
  const pagesRef = pdfDoc.getDictEntry(catalogDict, 'Pages');
  if (!pagesRef) return [];

  const pages = [];
  const visit = (refOrDict, inheritedResources, inheritedMediaBox, visited = new Set()) => {
    const refM = refOrDict && refOrDict.trim().match(/^(\d+)\s+\d+\s+R$/);
    const objNum = refM ? Number(refM[1]) : null;
    if (objNum !== null) {
      if (visited.has(objNum)) return;
      visited.add(objNum);
    }
    const dict = pdfDoc.resolveValue(refOrDict);
    if (!dict) return;
    const res = pdfDoc.getDictEntry(dict, 'Resources') || inheritedResources;
    const mediaBox = pdfDoc.getDictEntry(dict, 'MediaBox') || inheritedMediaBox;
    const typeEntry = pdfDoc.getDictEntry(dict, 'Type');
    if (typeEntry === '/Pages') {
      const kidsEntry = pdfDoc.getDictEntry(dict, 'Kids');
      const kidsStr = pdfDoc.resolveValue(kidsEntry);
      if (kidsStr) {
        for (const km of kidsStr.matchAll(/(\d+\s+\d+\s+R)/g)) {
          visit(km[1], res, mediaBox, visited);
        }
      }
    } else if (typeEntry === '/Page' && objNum !== null) {
      pages.push({ objNum, dict, resourcesEntry: res, mediaBox });
    }
  };
  visit(pagesRef, null, '[0 0 595.28 841.89]');
  return pages;
}

function buildFontDecodersForResources(pdfDoc, resourcesEntry) {
  const decoders = new Map();
  const resDict = pdfDoc.resolveValue(resourcesEntry);
  if (!resDict) return decoders;
  const fontEntry = pdfDoc.getDictEntry(resDict, 'Font');
  const fontDict = pdfDoc.resolveValue(fontEntry);
  if (!fontDict) return decoders;
  const inner = fontDict.trim().startsWith('<<') ? fontDict.trim().slice(2, -2) : fontDict;
  for (const fm of inner.matchAll(/(\/[A-Za-z0-9._+-]+)\s+(\d+\s+\d+\s+R)/g)) {
    decoders.set(fm[1], buildFontDecoder(pdfDoc, fm[2]));
  }
  return decoders;
}

function extractPdfTextWithCMap(pdfBuffer) {
  const pdfDoc = parsePdfDocument(pdfBuffer);
  if (!pdfDoc) return '';
  const pages = collectPdfPages(pdfDoc);
  if (!pages.length) return '';
  const allLines = [];
  for (const page of pages) {
    const decoders = buildFontDecodersForResources(pdfDoc, page.resourcesEntry);
    const contentsEntry = pdfDoc.getDictEntry(page.dict, 'Contents');
    if (!contentsEntry) continue;
    const contentsResolved = pdfDoc.resolveValue(contentsEntry);
    const streamRefs = [];
    if (/^\d+\s+\d+\s+R$/.test(contentsEntry.trim())) {
      const m = contentsEntry.trim().match(/^(\d+)/);
      const st = pdfDoc.getStreamDecoded(Number(m[1]));
      if (st) streamRefs.push(Number(m[1]));
      else if (contentsResolved && contentsResolved.startsWith('[')) {
        for (const rm of contentsResolved.matchAll(/(\d+)\s+\d+\s+R/g)) streamRefs.push(Number(rm[1]));
      }
    } else if (contentsEntry.trim().startsWith('[')) {
      for (const rm of contentsEntry.matchAll(/(\d+)\s+\d+\s+R/g)) streamRefs.push(Number(rm[1]));
    }
    const stateRef = { gs: createInitialPdfGState() };
    const filledRects = [];
    for (const sId of streamRefs) {
      const st = pdfDoc.getStreamDecoded(sId);
      if (!st) continue;
      const ops = parsePdfStreamTextOps(st.text, decoders, stateRef, filledRects);
      for (const line of groupPdfTextOpsIntoLines(ops)) {
        const { text } = buildPdfLineTextAndMap(line.ops);
        if (text.trim()) allLines.push(text.trim());
      }
    }
  }
  return allLines.join('\n');
}

function buildPdfIncrementalUpdate(pdfDoc, updatedObjects) {
  // updatedObjects: Map<objNum, Buffer (body between "N 0 obj\n" and "\nendobj\n")>
  const sortedIds = [...updatedObjects.keys()].sort((a, b) => a - b);
  if (!sortedIds.length) return pdfDoc.pdfBuffer;

  const chunks = [pdfDoc.pdfBuffer];
  const needsNl = pdfDoc.pdfBuffer.length > 0 && pdfDoc.pdfBuffer[pdfDoc.pdfBuffer.length - 1] !== 0x0A;
  if (needsNl) chunks.push(Buffer.from('\n', 'latin1'));
  let byteOffset = pdfDoc.pdfBuffer.length + (needsNl ? 1 : 0);

  const offsets = new Map();
  for (const id of sortedIds) {
    offsets.set(id, byteOffset);
    const body = updatedObjects.get(id);
    const head = Buffer.from(`${id} 0 obj\n`, 'latin1');
    const tail = Buffer.from('\nendobj\n', 'latin1');
    chunks.push(head, body, tail);
    byteOffset += head.length + body.length + tail.length;
  }

  let newSize = Math.max(pdfDoc.maxObjSize, sortedIds[sortedIds.length - 1] + 1);
  const rootEntry = pdfDoc.getDictEntry(pdfDoc.trailerDict, 'Root');
  const infoEntry = pdfDoc.getDictEntry(pdfDoc.trailerDict, 'Info');
  const idEntry = pdfDoc.getDictEntry(pdfDoc.trailerDict, 'ID');

  if (!pdfDoc.usesXRefStream) {
    const xrefPos = byteOffset;
    let xref = 'xref\n';
    // Emit contiguous subsections
    let i = 0;
    while (i < sortedIds.length) {
      let j = i;
      while (j + 1 < sortedIds.length && sortedIds[j + 1] === sortedIds[j] + 1) j++;
      const startId = sortedIds[i];
      const count = j - i + 1;
      xref += `${startId} ${count}\n`;
      for (let k = i; k <= j; k++) {
        xref += `${String(offsets.get(sortedIds[k])).padStart(10, '0')} 00000 n \n`;
      }
      i = j + 1;
    }
    let tr = `<< /Size ${newSize} /Prev ${pdfDoc.latestStartXref}`;
    if (rootEntry) tr += ` /Root ${rootEntry}`;
    if (infoEntry) tr += ` /Info ${infoEntry}`;
    if (idEntry) tr += ` /ID ${idEntry}`;
    tr += ' >>';
    xref += `trailer\n${tr}\nstartxref\n${xrefPos}\n%%EOF\n`;
    chunks.push(Buffer.from(xref, 'latin1'));
  } else {
    // PDF 1.5+ Cross-Reference Stream incremental update
    const xrefObjId = newSize;
    newSize = xrefObjId + 1;
    const xrefPos = byteOffset;
    const allIds = [...sortedIds, xrefObjId];
    offsets.set(xrefObjId, xrefPos);

    const indexPairs = [];
    const entryBufs = [];
    let i = 0;
    while (i < allIds.length) {
      let j = i;
      while (j + 1 < allIds.length && allIds[j + 1] === allIds[j] + 1) j++;
      indexPairs.push(allIds[i], j - i + 1);
      for (let k = i; k <= j; k++) {
        const b = Buffer.alloc(7);
        b[0] = 1; // type 1: uncompressed indirect object
        b.writeUInt32BE(offsets.get(allIds[k]), 1);
        b.writeUInt16BE(0, 5);
        entryBufs.push(b);
      }
      i = j + 1;
    }
    const xrefData = Buffer.concat(entryBufs);
    let dict = `<< /Type /XRef /Size ${newSize} /Prev ${pdfDoc.latestStartXref} /W [1 4 2] /Index [${indexPairs.join(' ')}] /Length ${xrefData.length}`;
    if (rootEntry) dict += ` /Root ${rootEntry}`;
    if (infoEntry) dict += ` /Info ${infoEntry}`;
    if (idEntry) dict += ` /ID ${idEntry}`;
    dict += ' >>';
    chunks.push(
      Buffer.from(`${xrefObjId} 0 obj\n${dict}\nstream\n`, 'latin1'),
      xrefData,
      Buffer.from(`\nendstream\nendobj\nstartxref\n${xrefPos}\n%%EOF\n`, 'latin1')
    );
  }
  return Buffer.concat(chunks);
}

function makeFlateStreamObjBuffer(dataBuf, extraDictEntries = '') {
  const comp = zlib.deflateSync(dataBuf);
  const hdr = Buffer.from(`<< /Filter /FlateDecode /Length ${comp.length}${extraDictEntries ? ` ${extraDictEntries}` : ''} >>\nstream\n`, 'latin1');
  return Buffer.concat([hdr, comp, Buffer.from('\nendstream', 'latin1')]);
}

function redactPdfInPlace(pdfBuffer, nameInfo, stats, logoPngPath = null, removePersonalDetails = true) {
  const pdfDoc = parsePdfDocument(pdfBuffer);
  if (!pdfDoc) return null;
  const pages = collectPdfPages(pdfDoc);
  if (!pages.length) return null;

  const updatedObjects = new Map();
  let nextObjId = pdfDoc.maxObjSize;
  const allocId = () => nextObjId++;

  const processedStreams = new Set();

  const redactStreamById = (streamId, fontDecoders, stateRef, filledRects, extraDict = '') => {
    if (processedStreams.has(streamId)) return;
    processedStreams.add(streamId);
    const st = pdfDoc.getStreamDecoded(streamId);
    if (!st) return;

    const textOps = parsePdfStreamTextOps(st.text, fontDecoders, stateRef, filledRects);
    if (!textOps.length) return;

    const lines = groupPdfTextOpsIntoLines(textOps);
    const modifiedOps = new Set();
    for (const line of lines) {
      const { text, charOwners } = buildPdfLineTextAndMap(line.ops);
      if (!text.trim()) continue;
      const spans = findPersonalDetailSpans(text, nameInfo, stats);
      if (!spans.length) continue;
      for (const sp of spans) {
        for (let ci = sp.start; ci < sp.end && ci < charOwners.length; ci++) {
          if (charOwners[ci]) charOwners[ci].redacted = true;
        }
      }
      for (const op of line.ops) {
        if (op.elements.some((e) => e.kind === 'glyph' && e.redacted)) modifiedOps.add(op);
      }
    }

    if (!modifiedOps.size) return;
    const reps = [...modifiedOps].sort((a, b) => b.opStart - a.opStart);
    let rewritten = st.text;
    for (const op of reps) {
      const repl = rewritePdfTextOpWithBgColor(op);
      rewritten = rewritten.slice(0, op.opStart) + repl + rewritten.slice(op.opEnd);
    }
    updatedObjects.set(streamId, makeFlateStreamObjBuffer(Buffer.from(rewritten, 'latin1'), extraDict));
  };

  if (removePersonalDetails) {
  for (const page of pages) {
    const decoders = buildFontDecodersForResources(pdfDoc, page.resourcesEntry);
    const contentsEntry = pdfDoc.getDictEntry(page.dict, 'Contents');
    const streamRefs = [];
    if (contentsEntry) {
      const trimmed = contentsEntry.trim();
      if (/^\d+\s+\d+\s+R$/.test(trimmed)) {
        const refId = Number(trimmed.match(/^(\d+)/)[1]);
        const st = pdfDoc.getStreamDecoded(refId);
        if (st) {
          streamRefs.push(refId);
        } else {
          const arr = pdfDoc.getObjectBody(refId);
          if (arr && arr.startsWith('[')) {
            for (const rm of arr.matchAll(/(\d+)\s+\d+\s+R/g)) streamRefs.push(Number(rm[1]));
          }
        }
      } else if (trimmed.startsWith('[')) {
        for (const rm of trimmed.matchAll(/(\d+)\s+\d+\s+R/g)) streamRefs.push(Number(rm[1]));
      }
    }

    const stateRef = { gs: createInitialPdfGState() };
    const filledRects = [];
    for (const sId of streamRefs) {
      redactStreamById(sId, decoders, stateRef, filledRects);
    }

    // Also inspect Form XObjects referenced by this page (e.g., Canva/Figma/Illustrator PDFs)
    const resDict = pdfDoc.resolveValue(page.resourcesEntry);
    if (resDict) {
      const xobjEntry = pdfDoc.getDictEntry(resDict, 'XObject');
      const xobjDict = pdfDoc.resolveValue(xobjEntry);
      if (xobjDict) {
        for (const xm of xobjDict.matchAll(/\/[A-Za-z0-9._+-]+\s+(\d+)\s+\d+\s+R/g)) {
          const xId = Number(xm[1]);
          const xSt = pdfDoc.getStreamDecoded(xId);
          if (xSt && /\/Subtype\s*\/Form\b/.test(xSt.dict)) {
            const formRes = pdfDoc.getDictEntry(xSt.dict, 'Resources') || page.resourcesEntry;
            const formDecoders = buildFontDecodersForResources(pdfDoc, formRes);
            // Preserve Form XObject metadata entries (Type, Subtype, BBox, Matrix, Resources)
            const keepEntries = [];
            for (const key of ['Type', 'Subtype', 'BBox', 'Matrix', 'Resources', 'FormType', 'Group']) {
              const val = pdfDoc.getDictEntry(xSt.dict, key);
              if (val) keepEntries.push(`/${key} ${val}`);
            }
            redactStreamById(xId, formDecoders, { gs: createInitialPdfGState() }, filledRects.slice(), keepEntries.join(' '));
          }
        }
      }
    }

    // Scrub mailto: / linkedin.com URI link annotations on this page without removing annotation geometry
    const annotsEntry = pdfDoc.getDictEntry(page.dict, 'Annots');
    if (annotsEntry) {
      const annotsVal = pdfDoc.resolveValue(annotsEntry);
      if (annotsVal) {
        for (const am of annotsVal.matchAll(/(\d+)\s+\d+\s+R/g)) {
          const aId = Number(am[1]);
          if (updatedObjects.has(aId)) continue;
          const aBody = pdfDoc.getObjectBody(aId);
          if (!aBody || !/\/URI\s*\(/i.test(aBody)) continue;
          const updatedAnnot = aBody.replace(/\/URI\s*\(([^()\\]*(?:\\.[^()\\]*)*)\)/g, (full, uriRaw) => {
            const u = unescapePdfString(uriRaw);
            if (/linkedin\.com/i.test(u)) {
              stats.linkedin_redacted++;
              return '/URI ()';
            }
            if (/^mailto:/i.test(u)) {
              stats.emails_redacted++;
              return '/URI ()';
            }
            return full;
          });
          if (updatedAnnot !== aBody) {
            // Suppress visible link rectangle border if any
            const cleanAnnot = updatedAnnot.replace(/\/Border\s*\[[^\]]*\]/, '/Border [0 0 0]');
            updatedObjects.set(aId, Buffer.from(cleanAnnot, 'latin1'));
          }
        }
      }
    }
  }
  }

  // Append a dedicated Visual IT Solutions Pvt Ltd company page at the end of the PDF
  // without touching any existing resume page, layout, margins, fonts, or page breaks.
  if (logoPngPath) {
    const rootEntry = pdfDoc.getDictEntry(pdfDoc.trailerDict, 'Root');
    const catalogDict = rootEntry ? pdfDoc.resolveValue(rootEntry) : null;
    const pagesRootRef = catalogDict ? pdfDoc.getDictEntry(catalogDict, 'Pages') : null;
    const prm = pagesRootRef && pagesRootRef.trim().match(/^(\d+)\s+\d+\s+R$/);
    if (prm) {
      const pagesRootId = Number(prm[1]);
      const pagesRootDict = pdfDoc.resolveValue(pagesRootRef);
      if (pagesRootDict) {
        const lastPage = pages[pages.length - 1];
        const boxStr = pdfDoc.resolveValue(pdfDoc.getDictEntry(lastPage.dict, 'CropBox') || lastPage.mediaBox) || '[0 0 595.28 841.89]';
        const boxNums = (boxStr.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
        const pageW = boxNums.length >= 4 ? Math.max(300.0, Math.abs(boxNums[2] - boxNums[0])) : 595.28;
        const pageH = boxNums.length >= 4 ? Math.max(400.0, Math.abs(boxNums[3] - boxNums[1])) : 841.89;

        const fontRegularId = allocId();
        updatedObjects.set(fontRegularId, Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 'latin1'));
        const fontBoldId = allocId();
        updatedObjects.set(fontBoldId, Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', 'latin1'));

        const logoInfo = parseRgbPng(logoPngPath);
        let xobjDict = '';
        if (logoInfo) {
          const logoObjId = allocId();
          const compLogo = zlib.deflateSync(logoInfo.rgb);
          const logoHdr = Buffer.from(
            `<< /Type /XObject /Subtype /Image /Width ${logoInfo.w} /Height ${logoInfo.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compLogo.length} >>\nstream\n`,
            'latin1'
          );
          updatedObjects.set(logoObjId, Buffer.concat([logoHdr, compLogo, Buffer.from('\nendstream', 'latin1')]));
          xobjDict = `/XObject << /ImVitsLogo ${logoObjId} 0 R >>`;
        }

        const companyStream = buildCompanyPagePdfStream(pageW, pageH, logoInfo, logoInfo ? '/ImVitsLogo' : null);
        const companyStreamId = allocId();
        updatedObjects.set(companyStreamId, makeFlateStreamObjBuffer(Buffer.from(companyStream, 'latin1')));

        const companyPageId = allocId();
        updatedObjects.set(
          companyPageId,
          Buffer.from(
            `<< /Type /Page /Parent ${pagesRootId} 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> ${xobjDict} >> /Contents ${companyStreamId} 0 R >>`,
            'latin1'
          )
        );

        const kidsEntry = pdfDoc.getDictEntry(pagesRootDict, 'Kids');
        const kidsResolved = (kidsEntry ? (pdfDoc.resolveValue(kidsEntry) || '[]') : '[]').trim();
        const newKids = kidsResolved.endsWith(']')
          ? `${kidsResolved.slice(0, -1)} ${companyPageId} 0 R ]`
          : `[ ${companyPageId} 0 R ]`;
        let updatedPagesDict = setPdfDictEntry(pagesRootDict, 'Kids', newKids);
        updatedPagesDict = setPdfDictEntry(updatedPagesDict, 'Count', String(pages.length + 1));
        updatedObjects.set(pagesRootId, Buffer.from(updatedPagesDict, 'latin1'));
      }
    }
  }

  return buildPdfIncrementalUpdate(pdfDoc, updatedObjects);
}

function stampLogoIntoDocxFiles(filesMap, logoPngPath) {
  let hasLogo = Boolean(logoPngPath && fs.existsSync(logoPngPath));
  let cx = 2600000, cy = 1020000;
  if (hasLogo) {
    filesMap.set('word/media/visual_it_logo.png', fs.readFileSync(logoPngPath));
    const logoInfo = parseRgbPng(logoPngPath);
    if (logoInfo && logoInfo.w > 0 && logoInfo.h > 0) {
      const scale = Math.min(2600000 / logoInfo.w, 1050000 / logoInfo.h);
      cx = Math.round(logoInfo.w * scale);
      cy = Math.round(logoInfo.h * scale);
    }
    if (filesMap.has('[Content_Types].xml')) {
      let ct = filesMap.get('[Content_Types].xml').toString('utf8');
      if (!ct.includes('Extension="png"')) {
        ct = ct.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>');
        filesMap.set('[Content_Types].xml', Buffer.from(ct, 'utf8'));
      }
    }
    if (filesMap.has('word/_rels/document.xml.rels')) {
      let rels = filesMap.get('word/_rels/document.xml.rels').toString('utf8');
      if (!rels.includes('rIdVitsLogo')) {
        rels = rels.replace(
          '</Relationships>',
          '<Relationship Id="rIdVitsLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/visual_it_logo.png"/></Relationships>'
        );
        filesMap.set('word/_rels/document.xml.rels', Buffer.from(rels, 'utf8'));
      }
    } else {
      filesMap.set(
        'word/_rels/document.xml.rels',
        Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdVitsLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/visual_it_logo.png"/></Relationships>', 'utf8')
      );
    }
  }

  const logoParaXml = hasLogo ? `  <w:p>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="360" w:after="240"/></w:pPr>
    <w:r>
      <w:drawing>
        <wp:inline distT="0" distB="0" distL="0" distR="0">
          <wp:extent cx="${cx}" cy="${cy}"/>
          <wp:effectExtent l="0" t="0" r="0" b="0"/>
          <wp:docPr id="904201" name="Visual IT Solutions Logo"/>
          <wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
          <a:graphic>
            <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:pic>
                <pic:nvPicPr><pic:cNvPr id="904201" name="visual_it_logo.png"/><pic:cNvPicPr/></pic:nvPicPr>
                <pic:blipFill><a:blip r:embed="rIdVitsLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
                <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
              </pic:pic>
            </a:graphicData>
          </a:graphic>
        </wp:inline>
      </w:drawing>
    </w:r>
  </w:p>` : '';

  const companyPageXml = `  <w:p><w:r><w:br w:type="page"/></w:r></w:p>
${logoParaXml}
  <w:p>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:after="80"/></w:pPr>
    <w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="38"/><w:szCs w:val="38"/></w:rPr><w:t>Visual IT Solutions Pvt Ltd</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="200"/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="10" w:color="2563EB"/></w:pBdr></w:pPr>
    <w:r><w:rPr><w:color w:val="2563EB"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>IT Services  |  Consulting  |  Software Development  |  Technical Staffing  |  AI/ML &amp; RPA</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="160" w:after="200"/><w:shd w:val="clear" w:color="auto" w:fill="F4F7FB"/></w:pPr>
    <w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">Headquarters: Hyderabad, India   |   Website: https://visualit.in   |   Platform: TalentLens AI (https://refrly.com)</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:spacing w:before="200" w:after="100"/></w:pPr>
    <w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t>ABOUT VISUAL IT SOLUTIONS</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:spacing w:before="0" w:after="180" w:line="300" w:lineRule="auto"/></w:pPr>
    <w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Visual IT Solutions Pvt Ltd is a Hyderabad-based IT services, consulting, software development, technical staffing, and AI/ML &amp; RPA delivery partner. Through TalentLens AI (refrly.com), our recruitment workflow aligns thoroughly vetted engineering and consulting talent with enterprise business outcomes across India and global delivery hubs.</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:spacing w:before="160" w:after="100"/></w:pPr>
    <w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t>RECRUITMENT, CONSULTING &amp; DELIVERY CAPABILITIES</w:t></w:r>
  </w:p>
  <w:p><w:pPr><w:spacing w:before="40" w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">• Talent Sourcing: </w:t></w:r><w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Targeted sourcing across Full-Stack, Cloud, Data Engineering, Enterprise ERP, AI/ML, and RPA.</w:t></w:r></w:p>
  <w:p><w:pPr><w:spacing w:before="40" w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">• Technical &amp; Soft-Skills Vetting: </w:t></w:r><w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Structured multi-perspective evaluation balancing architecture depth and hiring bar calibration.</w:t></w:r></w:p>
  <w:p><w:pPr><w:spacing w:before="40" w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">• Contract &amp; Full-Time IT Staffing: </w:t></w:r><w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Staff augmentation, contract-to-hire (C2H), dedicated offshore pods, and permanent placement.</w:t></w:r></w:p>
  <w:p><w:pPr><w:spacing w:before="40" w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">• AI/ML &amp; Consulting Alignment: </w:t></w:r><w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Domain-aligned engineers for enterprise modernization, MLOps, and RPA transformation roadmaps.</w:t></w:r></w:p>
  <w:p><w:pPr><w:spacing w:before="40" w:after="240"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0B1F3A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">• Client Delivery &amp; Branded Dossiers: </w:t></w:r><w:r><w:rPr><w:color w:val="334155"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t>Privacy-safe blind candidate submissions and client-ready technical profiles via TalentLens AI.</w:t></w:r></w:p>
  <w:p>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="240" w:after="0"/><w:pBdr><w:top w:val="single" w:sz="4" w:space="8" w:color="CBD5E1"/></w:pBdr></w:pPr>
    <w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="17"/><w:szCs w:val="17"/></w:rPr><w:t>Presented by Visual IT Solutions Pvt Ltd  |  Hyderabad, India  |  visualit.in  |  refrly.com</w:t></w:r>
  </w:p>`;

  if (filesMap.has('word/document.xml')) {
    let doc = filesMap.get('word/document.xml').toString('utf8');
    doc = doc.replace(/<w:document\b[^>]*>/, (tag) => {
      const req = [
        ['xmlns:r', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'],
        ['xmlns:wp', 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'],
        ['xmlns:a', 'http://schemas.openxmlformats.org/drawingml/2006/main'],
        ['xmlns:pic', 'http://schemas.openxmlformats.org/drawingml/2006/picture'],
      ];
      let add = '';
      for (const [attr, uri] of req) {
        if (!tag.includes(`${attr}=`)) add += ` ${attr}="${uri}"`;
      }
      return add ? `${tag.slice(0, -1)}${add}>` : tag;
    });

    if (/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>(?=\s*<\/w:body>)/.test(doc)) {
      doc = doc.replace(/(<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>(?=\s*<\/w:body>))/, `\n${companyPageXml}\n$1`);
    } else {
      doc = doc.replace('</w:body>', `\n${companyPageXml}\n</w:body>`);
    }
    filesMap.set('word/document.xml', Buffer.from(doc, 'utf8'));
  }
}

export function processResumeEdit(fileBuffer, originalFilename, ext, removePersonalDetails, addCompanyLogo) {
  const cleanExt = ext.toLowerCase().replace(/^\./, '');
  let rawText = '';
  try {
    rawText = extractTextFromBuffer(fileBuffer, cleanExt);
  } catch (e) {
    if (!(cleanExt === 'pdf' && !removePersonalDetails && addCompanyLogo)) throw e;
  }
  const nameSourceText = (cleanExt === 'pdf' && removePersonalDetails)
    ? (extractPdfTextWithCMap(fileBuffer) || rawText)
    : rawText;
  const nameInfo = detectCandidateName(nameSourceText, originalFilename);
  const stats = {
    last_name_redacted: false,
    emails_redacted: 0,
    phones_redacted: 0,
    linkedin_redacted: 0,
    first_name_preserved: nameInfo.first_name,
  };

  const outDir = path.join(ROOT_DIR, 'storage', 'edited');
  fs.mkdirSync(outDir, { recursive: true });
  const logoPngPath = path.join(ROOT_DIR, 'assets', 'images', 'visual-it-logo.png');

  let baseStem = path.parse(originalFilename).name;
  if (removePersonalDetails && nameInfo.last_name) {
    baseStem = baseStem.replace(new RegExp(`[\\s._-]*${escapeRegExp(nameInfo.last_name)}`, 'gi'), '').replace(/^[\s._-]+|[\s._-]+$/g, '');
    if (!baseStem) baseStem = nameInfo.first_name ? `${nameInfo.first_name}_Resume` : 'Candidate_Resume';
  }
  const safeStem = baseStem.replace(/[^A-Za-z0-9_-]+/g, '_') || 'Resume';
  const suffix = `${removePersonalDetails ? '_redacted' : ''}${addCompanyLogo ? '_VITS' : ''}` || '_processed';
  const uniqueId = crypto.randomBytes(5).toString('hex');

  let outputFilename, outputExt, outputBuffer;

  if (cleanExt === 'docx') {
    outputExt = 'docx';
    outputFilename = `${safeStem}${suffix}.docx`;
    const filesMap = readZip(fileBuffer);

    if (removePersonalDetails) {
      const themeColors = parseDocxThemeColors(filesMap);
      const styles = parseDocxStylesShading(filesMap, themeColors);
      const docXmlRaw = filesMap.has('word/document.xml') ? filesMap.get('word/document.xml').toString('utf8') : '';
      const pageBg = extractDocxPageBackground(docXmlRaw, themeColors);
      const ctx = { themeColors, styles, pageBg };

      for (const [name, content] of filesMap.entries()) {
        if (name === 'word/document.xml' || /^word\/(header|footer)\d*\.xml$/i.test(name) || name === 'word/footnotes.xml' || name === 'word/endnotes.xml') {
          const updated = redactWordXmlParagraphs(content.toString('utf8'), nameInfo, stats, ctx);
          filesMap.set(name, Buffer.from(updated, 'utf8'));
        } else if (name === 'docProps/core.xml') {
          const scrubbed = content.toString('utf8').replace(/<(dc:creator|cp:lastModifiedBy)[^>]*>[\s\S]*?<\/\1>/g, '<$1>Visual IT Solutions Pvt Ltd</$1>');
          filesMap.set(name, Buffer.from(scrubbed, 'utf8'));
        } else if (name.endsWith('.rels')) {
          const relStr = content.toString('utf8');
          const updated = relStr.replace(/Target="(https?:\/\/[^"]*linkedin\.com[^"]*|mailto:[^"]+)"/gi, (_, target) => {
            if (/linkedin\.com/i.test(target)) stats.linkedin_redacted++;
            else stats.emails_redacted++;
            return 'Target="https://refrly.com"';
          });
          if (updated !== relStr) filesMap.set(name, Buffer.from(updated, 'utf8'));
        }
      }
    }
    if (addCompanyLogo) {
      stampLogoIntoDocxFiles(filesMap, logoPngPath);
    }
    outputBuffer = writeZip(filesMap);
  } else if (cleanExt === 'pdf' && (removePersonalDetails || addCompanyLogo)) {
    outputExt = 'pdf';
    outputFilename = `${safeStem}${suffix}.pdf`;
    // Preserve exact original PDF resume pages (template, layout, fonts, geometry) via incremental update
    const inPlacePdf = redactPdfInPlace(fileBuffer, nameInfo, stats, addCompanyLogo ? logoPngPath : null, removePersonalDetails);
    if (inPlacePdf) {
      outputBuffer = inPlacePdf;
    } else {
      // Fallback only if PDF is encrypted or uses unsupported stream filters
      const headerNote = removePersonalDetails ? 'Candidate Profile (Blinded)' : 'Candidate Profile';
      outputBuffer = generatePdfBuffer(nameSourceText, addCompanyLogo ? logoPngPath : null, headerNote, removePersonalDetails ? { nameInfo, stats } : null);
    }
  } else if (cleanExt === 'pdf' || addCompanyLogo) {
    outputExt = 'pdf';
    outputFilename = `${safeStem}${suffix}.pdf`;
    const headerNote = removePersonalDetails ? 'Candidate Profile (Blinded)' : 'Candidate Profile';
    outputBuffer = generatePdfBuffer(
      rawText,
      addCompanyLogo ? logoPngPath : null,
      headerNote,
      removePersonalDetails ? { nameInfo, stats } : null
    );
  } else {
    outputExt = 'txt';
    outputFilename = `${safeStem}${suffix}.txt`;
    const processedText = removePersonalDetails ? redactText(rawText, nameInfo, stats) : rawText;
    outputBuffer = Buffer.from(processedText, 'utf8');
  }

  const storedName = `${uniqueId}_${outputFilename}`;
  const destPath = path.join(outDir, storedName);
  fs.writeFileSync(destPath, outputBuffer);

  return {
    output_filename: outputFilename,
    stored_path: `storage/edited/${storedName}`,
    output_ext: outputExt,
    file_size_bytes: outputBuffer.length,
    detected_first_name: nameInfo.first_name,
    redaction_summary: stats,
  };
}