// Sprawdzenie na sucho reguł startu nowego obrazu na env działającego kontenera (krok 05 wydania, src/start-check.ts):
//   docker exec glucohost-staging-api-1 env | docker run --rm -i --network none --entrypoint node glucohost-backend:cand-SHA \
//     dist/scripts/check-production-config.js api
// Czyta env ze stdin, nic nie łączy i nie zapisuje, wypisuje tylko nazwy zmiennych. Kod wyjścia: 0 = wystartuje, 1 = odmówi startu, 2 = env nie do oceny.
import { checkStartEnv, parseEnvLines } from '../src/start-check.js';

const role = process.argv[2];
if (role !== 'api' && role !== 'orchestrator') {
  console.error('usage: check-production-config.js api|orchestrator < env');
  process.exit(2);
}
let text = '';
for await (const chunk of process.stdin) text += String(chunk);
const { code, lines } = checkStartEnv(parseEnvLines(text), role);
for (const line of lines) console.log(line);
process.exit(code);
