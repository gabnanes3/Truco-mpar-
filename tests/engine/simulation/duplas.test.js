// Four players in two pairs (the `duplas` mode), in the same simulation as the individual tables.
import { simulateTable } from './suite.js';

simulateTable(4, {
  teams: [0, 1, 0, 1],
  matches: 300,
  label: '4 players in two pairs',
  seedBase: 41_000_000,
  timeoutSeedBase: 42_000_000,
});
