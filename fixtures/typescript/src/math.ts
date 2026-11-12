export function add(a: number, b: number): number {
  return a + b;
}

export function unusedHelper(): string {
  return 'unused';
}

export class Calculator {
  total = 0;

  push(value: number): number {
    this.total = add(this.total, value);
    return this.total;
  }
}
