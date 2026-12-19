// offscreen 文档只支持 chrome.runtime API：页面自动化所需的 tabs/scripting 调用经 service worker 代理。

const METHODS = ['query', 'sendMessage', 'get', 'update', 'executeScript'];

export function createTabsBridge(send = (message) => chrome.runtime.sendMessage(message)) {
  async function call(method, args) {
    const response = await send({ type: 'tabsCall', method, args });
    if (!response?.ok) {
      throw new Error(response?.error ?? `页面桥调用失败：${method}`);
    }
    return response.result;
  }

  return {
    tabs: {
      query: (...args) => call('query', args),
      sendMessage: (...args) => call('sendMessage', args),
      get: (...args) => call('get', args),
      update: (...args) => call('update', args),
    },
    scripting: {
      executeScript: (...args) => call('executeScript', args),
    },
  };
}

export { METHODS as TABS_BRIDGE_METHODS };
