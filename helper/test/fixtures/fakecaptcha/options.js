document.getElementById('save').onclick = () => chrome.storage.local.set({ apiKey: document.getElementById('key').value }).then(() => { document.getElementById('st').textContent = 'saved'; });
