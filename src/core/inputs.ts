/**
 * Typed action inputs. Unset inputs read as `undefined`; the raw source returns
 * "" when unset, like `core.getInput`.
 */

import * as core from "@actions/core";

import { ActionError } from "./errors.js";

export type InputSource = (name: string) => string;

export const actionsInputs: InputSource = (name) => core.getInput(name, { trimWhitespace: false });

export class Inputs {
  constructor(private readonly source: InputSource) {}

  raw(name: string): string {
    return this.source(name);
  }

  string(name: string): string | undefined {
    const value = this.source(name).trim();
    return value === "" ? undefined : value;
  }

  required(name: string): string {
    const value = this.string(name);
    if (value === undefined) throw new ActionError(`Input \`${name}\` is required.`);
    return value;
  }

  boolean(name: string): boolean | undefined {
    const value = this.string(name)?.toLowerCase();
    if (value === undefined) return undefined;
    if (value === "true") return true;
    if (value === "false") return false;
    throw new ActionError(`Input \`${name}\` must be \`true\` or \`false\` (got \`${value}\`).`);
  }

  integer(name: string, { min, max }: { min?: number; max?: number } = {}): number | undefined {
    const value = this.string(name);
    if (value === undefined) return undefined;
    const n = Number(value);
    if (!Number.isInteger(n) || (min !== undefined && n < min) || (max !== undefined && n > max)) {
      const range = [
        min !== undefined ? `>= ${min}` : "",
        max !== undefined ? `<= ${max}` : "",
      ].filter(Boolean);
      throw new ActionError(
        `Input \`${name}\` must be an integer${range.length ? ` ${range.join(" and ")}` : ""}.`,
      );
    }
    return n;
  }

  oneOf<const T extends string>(name: string, allowed: readonly T[]): T | undefined {
    const value = this.string(name);
    if (value === undefined) return undefined;
    if (!(allowed as readonly string[]).includes(value)) {
      throw new ActionError(
        `Input \`${name}\` must be one of ${allowed.map((a) => `\`${a}\``).join(", ")}.`,
      );
    }
    return value as T;
  }
}
