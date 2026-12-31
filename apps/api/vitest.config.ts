import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

const envFile = new URL('../../.env', import.meta.url).pathname;
if (existsSync(envFile)) process.loadEnvFile(envFile);
// Tests register made-up students, never addresses on the real BITS domain.
process.env.STUDENT_EMAIL_DOMAIN = 'students.atmos.example';

/** Test files share one database, so they always run in the same order. Vitest would otherwise start with
 * the last failures. Entry goes first: it counts tickets and Gold shows, which other files also create. */
class FixedOrder extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const place = (f: TestSpecification) => (f.moduleId.endsWith('/entry.test.ts') ? '' : f.moduleId);
    return [...files].sort((a, b) => place(a).localeCompare(place(b)));
  }
}

export default defineConfig({ test: { sequence: { sequencer: FixedOrder }, include: ['test/**/*.test.ts'], globalSetup: 'test/global-setup.ts', fileParallelism: false } });
