import { pgClientLayer } from '@kontor/db/connections';
import { Effect, Layer } from 'effect';
import { Settings } from '../shared/settings';

// Everything a command may need. The database client connects lazily, so
// commands that never query do not touch the database.
export const appLayer = Layer.unwrap(
  Effect.gen(function* () {
    const settings = yield* Settings;
    return pgClientLayer(settings.databaseUrl);
  }),
).pipe(Layer.provideMerge(Settings.layer));
