import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

describe('higiene de segredos (S-01)', () => {
  it('.gitignore impede commit de .env e variantes, mas permite .env.example', () => {
    const gitignore = read('.gitignore').split(/\r?\n/);
    expect(gitignore).toEqual(expect.arrayContaining(['.env', '.env.*', '!.env.example']));
    const ignorado = (arquivo: string) => {
      try {
        execFileSync('git', ['check-ignore', '-q', '--no-index', arquivo], { cwd: root });
        return true;
      } catch {
        return false;
      }
    };
    expect(ignorado('.env')).toBe(true);
    expect(ignorado('.env.production')).toBe(true);
    expect(ignorado('chave.pem')).toBe(true);
    expect(ignorado('.env.example')).toBe(false);
  });

  it('.env.example contém apenas placeholders de segredo', () => {
    const linhas = read('.env.example').split(/\r?\n/);
    const valor = (nome: string) => linhas.find((l) => l.startsWith(`${nome}=`))?.split('=')[1] ?? '';
    expect(valor('DB_PASSWORD')).toMatch(/change_me|^$/);
    expect(valor('AUDIT_IP_SALT')).toBe('');
  });

  it('docker-compose lê segredos do ambiente e nunca os define como literais', () => {
    const compose = read('docker-compose.yml');
    expect(compose).toMatch(/POSTGRES_PASSWORD: \$\{DB_PASSWORD:\?/);
    expect(compose).toMatch(/DB_PASSWORD: \$\{APP_DB_PASSWORD:-\$\{DB_PASSWORD:\?/);
    expect(compose).toMatch(/AUDIT_IP_SALT: \$\{AUDIT_IP_SALT:\?/);
    expect(compose).not.toMatch(/PASSWORD: (?!\$\{)\S+/);
  });

  it('README não traz atribuição de DB_PASSWORD com valor literal', () => {
    expect(read('README.md')).not.toMatch(/DB_PASSWORD\s*=\s*"[^"]{8,}"/);
  });

  it('o histórico conhecido de vazamento está registrado em .gitleaksignore sem expor valores', () => {
    const ignore = read('.gitleaksignore');
    expect(ignore).toContain('generic-api-key');
    expect(ignore).not.toMatch(/PASSWORD\s*[:=]/);
  });
});
