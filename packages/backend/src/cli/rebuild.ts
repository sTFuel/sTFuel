import 'reflect-metadata';
import { writeFileSync } from 'fs';
import { ethers } from 'ethers';
import AppDataSource from '../database/data-source';
import { config } from '../config/environment';
import stfuelAbi from '../contracts/stfuel.abi.json';
import { RebuildService } from '../services/RebuildService';

const USAGE = `Usage: rebuild [--from-chain] [--apply] [--report <file.json>]

Recalculates balances, node stakes and redemptions and lists what differs from the
database. Changes nothing unless --apply is given.

  --from-chain  Read the events from the chain instead of the database. This also
                finds events the database is missing, but can take hours.`;

const SHOWN = 50;

async function main() {
  const args = process.argv.slice(2);
  let apply = false;
  let fromChain = false;
  let reportFile: string | undefined;
  while (args.length > 0) {
    const arg = args.shift();
    if (arg === '--apply') apply = true;
    else if (arg === '--from-chain') fromChain = true;
    else if (arg === '--report' && args.length > 0) reportFile = args.shift();
    else {
      console.log(USAGE);
      process.exit(arg === '--help' ? 0 : 1);
    }
  }

  // The event code logs every event, which would bury the report
  const log = console.log;
  console.log = () => undefined;

  const provider = new ethers.JsonRpcProvider(config.thetaRpcUrls[0]);
  await AppDataSource.initialize();
  try {
    const report = await new RebuildService(provider, log).run({ apply, fromChain });

    log(`\nBlocks ${report.fromBlock} to ${report.toBlock}, ${report.events} events read from the ${fromChain ? 'chain' : 'database'}`);
    if (fromChain) log(`Events missing from the database: ${report.missingEvents}`);
    const supply = await new ethers.Contract(config.stfuelAddress, stfuelAbi, provider).totalSupply();
    log(`Sum of rebuilt balances:  ${report.rebuiltSupply}`);
    log(`Supply on the chain now:  ${supply} (equal if there was no mint or burn since the last scanned block)`);
    if (!fromChain && report.rebuiltSupply !== supply.toString()) {
      log('If the backend is up to date, the database is missing events. Use --from-chain to find them.');
    }

    log(`Rows that ${apply ? 'differed' : 'differ'}: ${report.differences.length}`);
    for (const { table, key, changes } of report.differences.slice(0, SHOWN)) {
      const text = Object.entries(changes).map(([column, [from, to]]) => `${column} ${from} -> ${to}`);
      log(`  ${table} ${key}: ${text.join(', ')}`);
    }
    if (report.differences.length > SHOWN) {
      log(`  ... and ${report.differences.length - SHOWN} more. Use --report to get all.`);
    }
    if (reportFile) writeFileSync(reportFile, JSON.stringify(report, null, 2));
    log(apply ? '\nApplied.' : '\nDry run: nothing was changed.');
  } finally {
    await AppDataSource.destroy();
    provider.destroy();
  }
}

main().catch((error) => {
  console.error(`Rebuild failed, nothing was changed: ${error.message}`);
  process.exit(1);
});
