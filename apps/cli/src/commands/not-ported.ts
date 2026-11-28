import { RuntimeError } from "../io.ts";

/** Marks a command whose port has not landed yet; test/oracle.ts reports its cases as skipped. */
export function notPorted(command: string): never {
  throw new RuntimeError(`'dith ${command}' is not ported to the TypeScript CLI yet`);
}
