// Test fixture only: asks its background and marks the page (never touches the CAPTCHA box).
chrome.runtime.sendMessage({ fakeFill: true }, (r) => {
  document.documentElement.dataset.fakeFill = r ? r.text + '@' + r.tab : 'none:' + (chrome.runtime.lastError && chrome.runtime.lastError.message);
});
