// @ts-check
function accumulate(values) {
  let total = 0;
  for (const v of values) {
    total += v;
  }
  return total;
}

function main() {
  const data = [1, 2, 3, 4];
  const result = accumulate(data);
  console.log(`result=${result}`);
}

main();
