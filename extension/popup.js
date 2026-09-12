/* global chrome */
(function () {
  const API = window.WebcalAggregatorAPI;
  const UI = window.WebcalAggregatorUI;
  if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('wa-dark');

  UI.mount(document.getElementById('app'), {
    addToGoogle: async (feedUrl, name) => {
      await chrome.storage.local.set({ waPending: { url: feedUrl, name, ts: Date.now() } });
      await API.openTab('https://calendar.google.com/calendar/u/0/r/settings/addbyurl');
      window.close();
    },
  });

  document.getElementById('open-options').addEventListener('click', () => API.openOptions());
})();
