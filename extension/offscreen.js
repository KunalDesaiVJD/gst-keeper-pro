// 0.18.3: reads back one file the browser saved (the GSTR-9 Table 8A file of
// the 8A pull), for background.js. An extension page's XMLHttpRequest can read
// a file:// address when "Allow access to file URLs" is on; fetch cannot.
// Read only; nothing is written or sent anywhere but back to background.js.
// 0.21.6: only this extension's background worker may ask (a content script on
// a portal tab can message this page too), and only for a saved file:
// file:// with no host, no query, no "..", a ZIP, Excel or JSON file. The
// background asks only for the 8A pull's own tracked download
// (gstk_g8a_seen, read back with chrome.downloads.search by its id).
const fromBackground = (s) => !!s && s.id === chrome.runtime.id && !s.tab
  && (s.url == null || !chrome.runtime.getURL || s.url === chrome.runtime.getURL('background.js'));
const savedFileUrl = (u) => {
  if (/(^|[\/\\])\.\.?([\/\\]|$)|%2e/i.test(u.replace(/^file:\/\//, ''))) return false; // no "." / ".." segments, raw or encoded
  let x = null;
  try { x = new URL(u); } catch (e) { return false; }
  if (x.protocol !== 'file:' || x.host !== '' || x.search || x.hash) return false;
  const segs = x.pathname.split('/').map((p) => { try { return decodeURIComponent(p); } catch (e) { return '..'; } });
  if (segs.some((p) => p === '..' || p === '.' || /[\\]\.\.([\\]|$)/.test(p))) return false;
  return /\.(zip|xlsx|xls|json)$/i.test(segs[segs.length - 1] || '');
};
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || typeof msg.gstkReadFile !== 'string' || !/^file:\/\//.test(msg.gstkReadFile)) return false;
  if (!fromBackground(sender) || !savedFileUrl(msg.gstkReadFile)) { reply({ ok: false, error: 'not a file this page reads' }); return false; }
  try {
    const x = new XMLHttpRequest();
    x.open('GET', msg.gstkReadFile);
    x.responseType = 'arraybuffer';
    x.onload = () => {
      const buf = x.response;
      if (!buf || !buf.byteLength) { reply({ ok: false, error: 'the file was empty or could not be opened' }); return; }
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      reply({ ok: true, b64: btoa(bin), size: bytes.length });
    };
    x.onerror = () => reply({ ok: false, error: 'Chrome refused to open the file (is "Allow access to file URLs" on for GST Keeper?)' });
    x.send();
  } catch (e) { reply({ ok: false, error: (e && e.message) || String(e) }); }
  return true;
});
