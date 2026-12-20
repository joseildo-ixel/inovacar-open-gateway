import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

describe('endurecimento de infraestrutura (S-12, S-13)', () => {
  const dockerfile = read('Dockerfile');
  const compose = read('docker-compose.yml');

  describe('Dockerfile', () => {
    it('fixa todas as imagens base por versão e digest', () => {
      const froms = dockerfile.match(/^FROM .+$/gm) ?? [];
      expect(froms.length).toBeGreaterThanOrEqual(2);
      for (const from of froms) expect(from).toMatch(/^FROM \S+:\d[^@\s]*@sha256:[0-9a-f]{64}( AS \w+)?$/);
    });

    it('roda como usuário não-root e declara HEALTHCHECK', () => {
      expect(dockerfile).toMatch(/^USER node$/m);
      expect(dockerfile).toMatch(/^HEALTHCHECK /m);
      expect(dockerfile).toContain('/api/v1/health');
    });

    it('atualiza pacotes do SO e remove npm/npx da imagem de produção', () => {
      const producao = dockerfile.slice(dockerfile.indexOf('AS production'));
      expect(producao).toContain('apk upgrade --no-cache');
      expect(producao).toMatch(/rm -rf .*\/usr\/local\/lib\/node_modules\/npm/);
    });

    it('não copia segredos nem .env para a imagem', () => {
      expect(dockerfile).not.toMatch(/COPY .*\.env/);
      expect(dockerfile).not.toMatch(/^ENV .*(PASSWORD|SECRET|TOKEN|SALT)/im);
    });
  });

  describe('docker-compose', () => {
    it('fixa as imagens de banco e cache por digest', () => {
      const images = compose.match(/^\s+image: .+$/gm) ?? [];
      expect(images).toHaveLength(2);
      for (const image of images) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
    });

    it('exige senha no Redis e a repassa à API sem valor padrão', () => {
      expect(compose).toContain('--requirepass');
      expect(compose).toMatch(/REDIS_PASSWORD: \$\{REDIS_PASSWORD:\?/);
      expect(compose).toMatch(/REDIS_URL: redis:\/\/:\$\{REDIS_PASSWORD:\?[^}]+\}@redis:6379/);
    });

    it('limita a memória do Redis com política LRU', () => {
      expect(compose).toContain('--maxmemory 128mb');
      expect(compose).toContain('--maxmemory-policy allkeys-lru');
    });

    it('publica banco e Redis apenas em loopback', () => {
      expect(compose).toContain('"127.0.0.1:5432:5432"');
      expect(compose).toContain('"127.0.0.1:6379:6379"');
    });

    it('publica a API em loopback por padrão, com exposição externa explícita', () => {
      expect(compose).toContain('"${API_BIND_ADDRESS:-127.0.0.1}:3000:3000"');
      expect(compose).not.toMatch(/- "3000:3000"/);
    });

    it('não confia em X-Forwarded-For por padrão', () => {
      expect(compose).toContain('TRUST_PROXY: ${TRUST_PROXY:-false}');
    });
  });

  describe('GitHub Actions', () => {
    const ci = read('.github/workflows/ci.yml');
    const valores = (chave: string) =>
      [...ci.matchAll(new RegExp(`^\\s+${chave}:[ \\t]*(\\S+)`, 'gm'))].map((match) => match[1]);

    it.each([
      ['DB_USER', 'POSTGRES_USER'],
      ['DB_PASSWORD', 'POSTGRES_PASSWORD'],
      ['DB_NAME', 'POSTGRES_DB'],
    ])('declara %s uma única vez, igual a %s do banco descartável', (daAplicacao, doServico) => {
      expect(valores(doServico)).toHaveLength(1);
      expect(valores(daAplicacao)).toEqual(valores(doServico));
    });
  });
});
