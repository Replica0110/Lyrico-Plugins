import vm from 'node:vm';
import { createHostApi } from './host-api.js';
import { loadStrings } from './i18n.js';
import { loadModuleEntry } from './modules.js';

export async function createRuntime(plugin, options = {}) {
  const host = createHostApi({ echoLogs: options.echoLogs });
  host.api.i18n = await loadStrings(plugin.root, plugin.manifest, options.locales ?? ['en']);
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Buffer,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    globalThis: {}
  };
  sandbox.globalThis = sandbox;
  sandbox.app = host.api.app;
  sandbox.runtime = host.api.runtime;
  sandbox.Platform = host.api;

  const context = vm.createContext(sandbox, {
    name: `LyricoPlugin:${plugin.manifest.id}`
  });

  const namespace = plugin.manifest.scriptType === 'module'
    ? await loadModuleEntry(plugin, context, Number(options.loadTimeoutMs ?? 15000))
    : null;
  if (!namespace) {
    vm.runInContext(plugin.script, context, {
      filename: plugin.manifest.entry ?? 'source.js',
      timeout: Number(options.loadTimeoutMs ?? 15000)
    });
  }

  return {
    host,
    context,
    async call(functionName, request) {
      const fn = namespace ? namespace[functionName] : context[functionName];
      if (typeof fn !== 'function') {
        throw new Error(`Plugin function ${functionName} is not defined`);
      }
      const startedAt = performance.now();
      const raw = await fn.call(namespace ? undefined : context, request);
      const durationMs = Math.round(performance.now() - startedAt);
      const serialized = raw === undefined ? 'null' : JSON.stringify(raw);
      return {
        raw: serialized === undefined ? 'null' : serialized,
        durationMs,
        logs: host.logs
      };
    }
  };
}
