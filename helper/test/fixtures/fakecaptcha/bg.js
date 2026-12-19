// Test fixture only: answers a fixed string with the saved key. Not a solver.
chrome.runtime.onMessage.addListener((m, sender, send) => {
  if (!m || !m.fakeFill) return;
  chrome.storage.local.get('apiKey').then((o) => send({ text: 'filled-with-' + (o.apiKey || 'no-key'), tab: sender.tab ? sender.tab.id : null }));
  return true;
});
