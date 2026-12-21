/** Writes `src/schemas/config.v1.schema.json` from the Zod config schema. */
import { mkdirSync, writeFileSync } from "node:fs";

import { z } from "zod";

import { ConfigV1 } from "../src/core/config/schema.js";

const schema = {
  ...z.toJSONSchema(ConfigV1, { target: "draft-2020-12", io: "input" }),
  $id: "https://raw.githubusercontent.com/xbow-engineering/xbow-actions/v0.1/src/schemas/config.v1.schema.json",
  title: "XBOW Actions config (version 1)",
};

mkdirSync("src/schemas", { recursive: true });
writeFileSync("src/schemas/config.v1.schema.json", `${JSON.stringify(schema, null, 2)}\n`);
console.log("Wrote src/schemas/config.v1.schema.json");
