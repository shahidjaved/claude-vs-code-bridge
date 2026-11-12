function parse(values: string[]): number[] {
  return values.map((v) => {
    try {
      return JSON.parse(v) as number;
    } catch {
      return 0;
    }
  });
}

function ratio(a: number, b: number): number {
  if (b === 0) throw new Error(`division by zero: ${a}/${b}`);
  return a / b;
}

const nums = parse(['4', 'x', '2']);
console.log('parsed', nums);
console.log(ratio(nums[0], nums[1]));
