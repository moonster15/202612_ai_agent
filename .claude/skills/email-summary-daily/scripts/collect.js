// 사용법: node collect.js <출력.json> [일수=3]
// 최근 N일 수신 메일 중 노션에 없는 메일만 수집한다. 읽기 전용(EXAMINE, BODY.PEEK).
const fs = require('fs'), tls = require('tls');
const { env, mask, listRows, key } = require('./lib');
const out = process.argv[2], days = Number(process.argv[3] || 3);
if (!out || !(days > 0)) { console.log('usage: node collect.js <out.json> [days]'); process.exit(1); }
const now = new Date(), from = new Date(now - days * 864e5);
const kst = d => new Date(+d + 9 * 36e5).toISOString().slice(0, 16) + ':00.000+09:00';
const own = Object.keys(env).filter(k => k.endsWith('_EMAIL')).map(k => env[k].toLowerCase());

const decode = (b, c) => { try { return new TextDecoder((c || 'utf-8').toLowerCase()).decode(b); } catch { return b.toString('utf8'); } };
const qp = s => Buffer.from(s.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
const header = s => { s = (s || '').replace(/\?=\s+=\?/g, '?==?');
  if (!/=\?/.test(s)) return decode(Buffer.from(s, 'latin1'));
  // 같은 문자셋으로 이어진 조각은 바이트를 합친 뒤 디코딩한다(한글 깨짐 방지).
  return s.replace(/(?:=\?[^?]+\?[BbQq]\?[^?]*\?=)+/g, run => { const parts = [...run.matchAll(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g)].map(m => [m[1], /b/i.test(m[2]) ? Buffer.from(m[3], 'base64') : qp(m[3].replace(/_/g, ' '))]);
    let r = ''; for (let i = 0; i < parts.length;) { let j = i; while (j < parts.length && parts[j][0].toLowerCase() === parts[i][0].toLowerCase()) j++; r += decode(Buffer.concat(parts.slice(i, j).map(p => p[1])), parts[i][0]); i = j; } return r; }); };
const utf7 = s => s.replace(/&([^-]*)-/g, (_, b) => b ? Buffer.from(b.replace(/,/g, '/'), 'base64').swap16().toString('utf16le') : '&');
const strip = h => h.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;|&zwnj;|&#847;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&middot;/g, '·').replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(+d); } catch { return ' '; } }).replace(/&amp;/g, '&');
function split(raw) { const i = raw.indexOf('\r\n\r\n'), H = {};
  for (const l of raw.slice(0, i < 0 ? raw.length : i).replace(/\r\n[ \t]+/g, ' ').split('\r\n')) { const k = l.indexOf(':'); if (k > 0) H[l.slice(0, k).toLowerCase()] ??= l.slice(k + 1).trim(); }
  return { H, body: i < 0 ? '' : raw.slice(i + 4) }; }
function walk(raw, o) { const { H, body } = split(raw), ct = H['content-type'] || 'text/plain', cd = H['content-disposition'] || '', b = ct.match(/boundary="?([^";]+)"?/i);
  if (/^multipart/i.test(ct) && b) { for (const s of body.split('--' + b[1]).slice(1)) { if (s.startsWith('--')) break; walk(s.replace(/^\r\n/, ''), o); } return; }
  const fn = (cd + ';' + ct).match(/(?:file)?name\*?="?([^";]+)"?/i);
  if (/^attachment/i.test(cd) || (fn && !/^text\/(plain|html)/i.test(ct))) { o.att.push(header(fn ? fn[1] : ct)); return; }
  if (/^text\//i.test(ct)) { const e = (H['content-transfer-encoding'] || '').toLowerCase();
    const x = e === 'base64' ? Buffer.from(body, 'base64') : e === 'quoted-printable' ? qp(body) : Buffer.from(body, 'latin1');
    const t = decode(x, (ct.match(/charset="?([^";\s]+)/i) || [])[1]); if (/html/i.test(ct)) o.html += strip(t); else o.text += t; } }

function connect(host) {
  const sock = tls.connect({ host, port: 993, servername: host }); let buf = Buffer.alloc(0), wait = null, n = 0;
  const fail = e => { if (wait) { const w = wait; wait = null; w.rej(e); } else sock.err = e; };
  sock.setTimeout(60000, () => { fail(Error('timeout')); sock.destroy(); }); sock.on('error', fail); sock.on('close', () => fail(Error('connection closed')));
  const parse = tag => { let p = 0, items = [], cur = { line: '', lits: [] }; for (;;) { const e = buf.indexOf('\r\n', p); if (e < 0) return null; const ln = buf.toString('latin1', p, e); p = e + 2; cur.line += ln;
    const m = ln.match(/\{(\d+)\}$/); if (m) { const k = +m[1]; if (buf.length < p + k) return null; cur.lits.push(buf.subarray(p, p + k)); p += k; continue; }
    items.push(cur); const L = cur.line; cur = { line: '', lits: [] }; if (tag === null || L.startsWith(tag + ' ')) { buf = buf.subarray(p); return items; } } };
  const pump = () => { if (!wait) return; const r = parse(wait.tag); if (r) { const w = wait; wait = null; w.res(r); } };
  sock.on('data', d => { buf = Buffer.concat([buf, d]); pump(); });
  const read = tag => new Promise((res, rej) => { if (sock.err) return rej(sock.err); wait = { tag, res, rej }; pump(); });
  const cmd = async c => { const t = 'A' + (++n), p = read(t); sock.write(t + ' ' + c + '\r\n'); const r = await p, last = r[r.length - 1].line; if (!/^A\d+ OK/.test(last)) throw Error(c.split(' ')[0] + ': ' + last); return r; };
  return { sock, read, cmd };
}
const q = s => '"' + s.replace(/(["\\])/g, '\\$1') + '"';

async function account(id, onNew) {
  const P = id.toUpperCase(), c = connect(env[P + '_IMAP_SERVER'].replace(/:\d+$/, '')), errors = [], seen = new Set(); let total = 0;
  try {
    await c.read(null); await c.cmd('LOGIN ' + q(env[P + '_EMAIL']) + ' ' + q(env[P + '_PASSWORD']));
    const boxes = (await c.cmd('LIST "" "*"')).filter(i => /^\* LIST/.test(i.line) && !/\\Noselect/i.test(i.line))
      .map(i => ({ flags: i.line, name: i.lits[0] ? i.lits[0].toString('latin1') : i.line.match(/(?:"((?:[^"\\]|\\.)*)"|(\S+))$/).slice(1).find(x => x !== undefined) }))
      .filter(b => !/\\(Sent|Drafts|Trash|Junk)/i.test(b.flags) && !/sent|draft|trash|deleted|junk|spam|보낸|보낼|임시|휴지통|스팸/i.test(utf7(b.name)));
    const s = new Date(+from + 9 * 36e5 - 864e5), M = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
    const since = s.getUTCDate() + '-' + M[s.getUTCMonth()] + '-' + s.getUTCFullYear();
    for (const b of boxes) try {
      await c.cmd('EXAMINE ' + q(b.name));
      const uids = (await c.cmd('UID SEARCH SINCE ' + since)).filter(i => /^\* SEARCH/.test(i.line)).flatMap(i => i.line.replace('* SEARCH', '').match(/\d+/g) || []);
      for (const u of uids) {
        const f = (await c.cmd(`UID FETCH ${u} (INTERNALDATE BODY.PEEK[HEADER])`)).find(i => /FETCH/.test(i.line) && i.lits.length);
        if (!f) { errors.push(`${utf7(b.name)}: header fetch failed (uid ${u})`); continue; }
        const at = new Date(f.line.match(/INTERNALDATE "([^"]+)"/)[1].trim().replace(/-/g, ' ')); if (at < from || at > now) continue;
        const { H } = split(f.lits[f.lits.length - 1].toString('latin1')), mid = H['message-id'] || `${utf7(b.name)}#${u}`; if (seen.has(mid)) continue; seen.add(mid);
        const addr = ((H.from || '').match(/[\w.+-]+@[\w.-]+/g) || []).pop()?.toLowerCase(), to = ((H.to || '') + ',' + (H.cc || '')).toLowerCase();
        if (own.includes(addr) && !own.some(o => to.includes(o))) continue; // 보낸 메일
        total++;
        const mail = { account: id, messageId: mid, date: kst(at), subject: header(H.subject).trim(), from: header(H.from).replace(/<[^>]*>/g, '').replace(/^\s*"|"\s*$/g, '').trim(), recipients: (to.match(/@/g) || []).length };
        if (/@/.test(mail.from) || !mail.from) mail.from = '표시명 없음';
        if (!onNew(mail)) continue;
        try { const g = (await c.cmd(`UID FETCH ${u} (BODY.PEEK[])`)).find(i => /FETCH/.test(i.line) && i.lits.length), o = { text: '', html: '', att: [] };
          walk(g.lits[g.lits.length - 1].toString('latin1'), o);
          const t = (o.text.trim().length > 80 ? o.text : o.html || o.text).replace(/https?:\/\/\S+/g, '[link]').replace(/[ \t\u00a0\u200b\u200c\u034f\u00ad]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
          mail.attachments = o.att; mail.bodyLength = t.length; mail.body = mask(t.slice(0, 4000));
        } catch (e) { mail.error = mask(e.message); errors.push(`body failed: ${mail.subject}`); }
      }
    } catch (e) { errors.push(`${utf7(b.name)}: ${mask(e.message)}`); }
    await c.cmd('LOGOUT').catch(() => {});
  } catch (e) { errors.push(mask(e.message)); }
  c.sock.destroy(); return { total, errors };
}

(async () => {
  const left = new Map(); for (const r of await listRows()) { const k = key(r.title, r.date); left.set(k, (left.get(k) || 0) + 1); }
  const mails = [], report = {}; let skipped = 0;
  for (const id of ['naver', 'google']) report[id] = await account(id, m => { const k = key(m.subject, m.date), n = left.get(k) || 0; if (n) { left.set(k, n - 1); skipped++; return false; } mails.push(m); return true; });
  mails.sort((a, b) => a.date < b.date ? -1 : 1); mails.forEach((m, i) => { m.id = 'M' + String(i + 1).padStart(3, '0'); });
  fs.writeFileSync(out, JSON.stringify({ from: kst(from), to: kst(now), mails }, null, 1));
  console.log(`기간 ${kst(from).slice(0, 16)} ~ ${kst(now).slice(0, 16)} KST`);
  for (const [k, v] of Object.entries(report)) console.log(`${k}: 수신 ${v.total}건` + (v.errors.length ? ` | 오류: ${v.errors.join(' / ')}` : ''));
  console.log(`노션 기적재 ${skipped}건, 신규 ${mails.length}건` + (mails.length ? `, 첫 신규 메일 ${mails[0].date.slice(0, 16)}` : ''));
  if (Object.values(report).some(v => v.errors.length)) process.exitCode = 2;
})().catch(e => { console.log('ERR', mask(e.message)); process.exit(1); });
