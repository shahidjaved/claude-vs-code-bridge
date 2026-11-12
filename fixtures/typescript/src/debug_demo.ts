function accumulate(values: number[]): number {
  let total = 0;
  for (const v of values) {
    total += v;
  }
  return total;
}

function main(): void {
  const data: number[] = [1, 2, 3, 4];
  const result = accumulate(data);
  console.log(`result=${result}`);
}

main();
