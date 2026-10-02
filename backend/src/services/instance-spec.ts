import type { AppConfig } from '../config.js';
import type { ContainerSpec } from '../ports.js';
import { instanceLabel } from '../domain/subdomain.js';
import { nightscoutEnvFor } from './ns-settings.js';

export const containerNameFor = (subdomain: string) => `ns-${subdomain}`;
export const mongoDbNameFor = (subdomain: string) => `ns_${subdomain.replace(/-/g, '_')}`;
export const mongoUserFor = (subdomain: string) => `u_${subdomain.replace(/-/g, '_')}`;
/** Host instancji: `<sub><INSTANCE_HOST_SUFFIX>.<BASE_DOMAIN>` (pusty sufiks => `<sub>.<BASE_DOMAIN>`). Jedyne miejsce budujące host w aplikacji (poza Traefik file i docker-guard, które dostają ten sam sufiks). */
export const instanceHost = (cfg: Pick<AppConfig, 'baseDomain'> & Partial<Pick<AppConfig, 'instanceHostSuffix'>>, subdomain: string) =>
  `${instanceLabel(subdomain, cfg.instanceHostSuffix ?? '')}.${cfg.baseDomain}`;
export const instanceUrl = (cfg: Pick<AppConfig, 'baseDomain'> & Partial<Pick<AppConfig, 'instanceHostSuffix'>>, subdomain: string) => `https://${instanceHost(cfg, subdomain)}`;

/** Specyfikacja kontenera Nightscout – jedno miejsce, z którego korzysta Docker i fake (testy sprawdzają etykiety/limity). */
export function buildContainerSpec(
  cfg: AppConfig,
  i: { id: string; subdomain: string; memLimitMb: number; mongoDb: string; mongoUser: string; mongoPassword: string; apiSecret: string; settings: Record<string, unknown>; sourceEnv?: Record<string, string> },
): ContainerSpec {
  const name = containerNameFor(i.subdomain);
  const host = instanceHost(cfg, i.subdomain);
  const router = `ns-${i.subdomain}`;
  const s = i.settings as Record<string, string | undefined>;
  const heap = Math.max(64, Math.floor(i.memLimitMb * 0.66));
  const uri = `mongodb://${encodeURIComponent(i.mongoUser)}:${encodeURIComponent(i.mongoPassword)}@${cfg.mongoInternalHost}/${i.mongoDb}?authSource=${i.mongoDb}`;
  return {
    name,
    image: cfg.nsImage,
    memLimitMb: i.memLimitMb,
    ...(cfg.capacity.instanceCpus ? { cpus: cfg.capacity.instanceCpus } : {}),
    restart: 'unless-stopped',
    network: cfg.dockerNetwork,
    env: {
      API_SECRET: i.apiSecret,
      MONGODB_URI: uri,
      PORT: '1337',
      HOSTNAME: '0.0.0.0',
      INSECURE_USE_HTTP: 'true', // TLS kończy Traefik
      NODE_OPTIONS: `--max-old-space-size=${heap}`,
      DISPLAY_UNITS: s.units === 'mmol' ? 'mmol' : 'mg/dl',
      TIME_FORMAT: '24',
      // `connect` (nightscout-connect, Nightscout ≥ 15) tylko gdy osoba pobiera z chmury producenta (Źródła danych)
      ENABLE: `careportal boluscalc iob cob basal bwp cage sage iage pump openaps loop${i.sourceEnv?.CONNECT_SOURCE ? ' connect' : ''}`,
      AUTH_DEFAULT_ROLES: 'denied',
      CUSTOM_TITLE: 'Nightscout',
      ...nightscoutEnvFor(i.settings.instanceSettings, s.units), // whitelista z checkoutu (brak => dotychczasowe zachowanie); nie nadpisuje API_SECRET/MONGODB_URI (inne klucze)
      ...(i.sourceEnv ?? {}), // tylko klucze CONNECT_* (services/data-sources.ts)
    },
    labels: {
      saas: 'true',
      'saas.instance': i.id,
      // TRAEFIK_MODE=file: routing zapisuje orchestrator do pliku (src/infra/traefik-file.ts); kontener nie niesie etykiet traefik.* (Traefik nie musi czytać Dockera)
      ...(cfg.traefik.mode === 'labels'
        ? {
            'traefik.enable': 'true',
            'traefik.docker.network': cfg.dockerNetwork,
            [`traefik.http.routers.${router}.rule`]: `Host(\`${host}\`)`,
            [`traefik.http.routers.${router}.entrypoints`]: 'websecure',
            [`traefik.http.routers.${router}.tls.certresolver`]: cfg.traefikCertResolver,
            [`traefik.http.services.${router}.loadbalancer.server.port`]: '1337',
          }
        : {}),
    },
    healthcheck: {
      test: ['CMD-SHELL', `node -e "require('http').get('http://127.0.0.1:1337/api/v1/status',r=>process.exit(r.statusCode===200||r.statusCode===401?0:1)).on('error',()=>process.exit(1))"`],
      intervalSec: 30,
      timeoutSec: 5,
      retries: 3,
      startPeriodSec: 40,
    },
  };
}
