/** Quantas das entradas menos usadas são examinadas a cada descarte (custo constante). */
const EVICTION_SCAN = 32;

/**
 * Mapa com tamanho máximo, para contadores e caches em memória. Cheio, descarta primeiro entradas
 * vencidas, depois a menos usada recentemente que não esteja protegida (ex.: um bloqueio ativo).
 * Nunca é esvaziado por inteiro: encher o mapa não pode zerar os contadores de segurança de todos.
 */
export class BoundedMap<V> {
  private readonly entries = new Map<string, V>();

  constructor(
    private readonly maxEntries: number,
    private readonly isExpired: (value: V, now: number) => boolean,
    private readonly isProtected: (value: V, now: number) => boolean = () => false,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: string, now = Date.now()): V | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    if (this.isExpired(value, now)) return undefined;
    this.entries.set(key, value); // reinsere: passa a ser a usada mais recentemente
    return value;
  }

  set(key: string, value: V, now = Date.now()): void {
    this.entries.delete(key);
    if (this.entries.size >= this.maxEntries) this.evict(now);
    this.entries.set(key, value);
  }

  clear(): void {
    this.entries.clear();
  }

  private evict(now: number): void {
    let scanned = 0;
    let candidate: string | undefined;
    for (const [key, value] of this.entries) {
      if (this.isExpired(value, now)) this.entries.delete(key);
      else if (candidate === undefined && !this.isProtected(value, now)) candidate = key;
      scanned += 1;
      if (scanned >= EVICTION_SCAN) break;
    }
    if (this.entries.size < this.maxEntries) return;
    const victim = candidate ?? this.entries.keys().next().value;
    if (victim !== undefined) this.entries.delete(victim);
  }
}
