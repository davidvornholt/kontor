import { bankToday } from '@kontor/archive/dates';
import {
  simulatedAccounts,
  simulatedBankCode,
  simulatedHolder,
  simulatedLogin,
  simulatedPayees,
  simulatedPin,
} from './fixtures';
import { startSimulatedBank } from './simulated-bank';

// The simulated bank on a fixed port, for trying Kontor out as docs/setup.md
// describes. Its pushTAN approvals go through on their own at the second
// status request, a few seconds after Kontor asks for one.

const bank = startSimulatedBank({
  login: simulatedLogin,
  pin: simulatedPin,
  bankCode: simulatedBankCode,
  holder: simulatedHolder,
  accounts: simulatedAccounts(bankToday(Date.now())),
  payees: simulatedPayees,
  port: 8080,
});
await Bun.write(Bun.stdout, `The simulated bank listens on ${bank.url}\n`);
