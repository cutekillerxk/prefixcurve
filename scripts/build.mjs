import { cp, mkdir, copyFile } from 'node:fs/promises';

await mkdir('dist', { recursive: true });
await cp('web', 'dist', { recursive: true });
await cp('lib', 'dist/lib', { recursive: true });
await cp('samples', 'dist/samples', { recursive: true });
await copyFile('examples/small.jsonl', 'dist/small.jsonl');
