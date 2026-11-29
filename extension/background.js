// LogVeil service worker: opens the side panel and hands selected text to it.
// Selected text goes to chrome.storage.session, which lives in memory only and
// is cleared when the browser closes. It is never written to disk or sent anywhere.

const MENU_ID = 'logveil-triage-selection';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: 'Triage selected log lines with LogVeil',
    contexts: ['selection'],
  });
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !info.selectionText || !tab?.windowId) return;
  // open() must run synchronously inside the user gesture, so it comes first.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  chrome.storage.session.set({ pendingLog: info.selectionText });
});
