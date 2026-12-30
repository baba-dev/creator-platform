import { PrismaClient } from "@aiwa/db";
import { compareSettlement } from "@aiwa/payments";
import { acceptanceReport, statementSchema } from "../src/paymob-acceptance";

async function statement() {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 65536) throw Error("Input too large");
    chunks.push(chunk);
  }
  return statementSchema.parse(
    JSON.parse(Buffer.concat(chunks).toString("utf8")),
  );
}
async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--settlement"))
    throw Error("Invalid command");
  const batch = args.length ? await statement() : null;
  const client = new PrismaClient({ log: [] });
  const options = { isolationLevel: "RepeatableRead" as const, timeout: 15000 };
  try {
    if (batch) {
      const result = await client.$transaction(
        (tx) =>
          compareSettlement(
            tx,
            batch,
            process.env.PAYMOB_INQUIRY_OWNER_ID ?? "",
          ),
        options,
      );
      console.log(JSON.stringify(result));
      if (!result.matched) process.exitCode = 2;
    } else {
      const report = await client.$transaction(
        (tx) => acceptanceReport(tx, process.env),
        options,
      );
      console.log(JSON.stringify(report));
    }
  } finally {
    await client.$disconnect();
  }
}
main().catch(() => {
  console.error(
    "Acceptance check failed. Verify input, merchant scope and database access.",
  );
  process.exitCode = 1;
});
