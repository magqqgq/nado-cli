import { createProgram } from './cli.js';

const program = createProgram();

program
  .parseAsync(process.argv)
  .then(() => {
    process.exit(process.exitCode ?? 0);
  })
  .catch((err: unknown) => {
    if (err instanceof Error && err.message) {
      console.error(err.message);
    }
    process.exit(1);
  });
