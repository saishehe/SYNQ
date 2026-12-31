import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

/** Writes /sw.js with the exact files of this build. Any change to them makes a new version. */
export function pwa(): Plugin {
  const at = (path: string) => new URL(path, import.meta.url);
  return {
    name: 'atmos-pwa', apply: 'build', enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const files = new Map<string, string | Uint8Array>();
        for (const item of Object.values(bundle)) if (!item.fileName.endsWith('.map')) files.set(`/${item.fileName}`, item.type === 'chunk' ? item.code : item.source);
        for (const name of readdirSync(at('public'))) files.set(`/${name}`, readFileSync(at(`public/${name}`)));
        if (!files.has('/index.html')) this.error('The service worker needs index.html');
        const source = readFileSync(at('sw.js'), 'utf8');
        const hash = createHash('sha256').update(source);
        for (const name of [...files.keys()].sort()) hash.update(name).update(files.get(name)!);
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: source.replace('__VERSION__', hash.digest('hex').slice(0, 12)).replace("['__FILES__']", JSON.stringify([...files.keys()].sort())) });
      },
    },
  };
}
