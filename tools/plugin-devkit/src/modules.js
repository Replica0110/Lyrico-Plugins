import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { isInside, toPosixPath } from './fs-utils.js';
import { LIMITS } from './spec.js';

// Desktop execution uses Node's ESM engine; Android execution is verified separately with QuickJS.
export async function loadModuleEntry(plugin, context, timeout) {
  if (!vm.SourceTextModule) throw new Error('ESM testing requires node --experimental-vm-modules');
  const root = fs.realpathSync(plugin.root);
  const cache = new Map();
  const linking = new Map();
  const evaluating = new Map();

  function resolve(specifier, base = path.join(root, '__entry__')) {
    if (!/^(\.\/|\.\.\/)/.test(specifier) || /[\\:?#\0]/.test(specifier)) {
      throw new Error(`Only relative .js/.mjs module imports are supported: ${specifier}`);
    }
    const file = fs.realpathSync(path.resolve(path.dirname(base), specifier));
    if (!isInside(root, file) || file === root) throw new Error(`Module path escapes plugin root: ${specifier}`);
    if (!/\.(js|mjs)$/i.test(file) || !fs.statSync(file).isFile()) throw new Error(`Not a JavaScript module: ${specifier}`);
    return file;
  }

  const entry = resolve('./' + (plugin.manifest.entry ?? 'source.js'));
  function attributes(options) {
    if (Object.keys(options?.attributes ?? options?.assert ?? options ?? {}).length) {
      throw new Error('Import attributes are not supported');
    }
  }
  function module(file) {
    if (cache.has(file)) return cache.get(file);
    const source = fs.readFileSync(file);
    if (source.length > LIMITS.entryBytes) throw new Error(`Module exceeds size limit: ${file}`);
    const value = new vm.SourceTextModule(source.toString('utf8'), {
      context,
      identifier: file,
      initializeImportMeta(meta) {
        meta.url = 'lyrico-plugin:/' + toPosixPath(path.relative(root, file)).split('/').map(encodeURIComponent).join('/');
        meta.main = file === entry;
      },
      async importModuleDynamically(specifier, importer, options) {
        attributes(options);
        const dependency = module(resolve(specifier, importer.identifier));
        await evaluate(dependency);
        return dependency;
      }
    });
    cache.set(file, value);
    return value;
  }
  async function evaluate(value) {
    if (value.status === 'unlinked') {
      linking.set(value, value.link((specifier, importer, options) => {
        attributes(options);
        return module(resolve(specifier, importer.identifier));
      }));
    }
    if (linking.has(value)) await linking.get(value);
    if (!evaluating.has(value)) evaluating.set(value, value.evaluate({ timeout }));
    await evaluating.get(value);
  }
  const main = module(entry);
  await evaluate(main);
  return main.namespace;
}
