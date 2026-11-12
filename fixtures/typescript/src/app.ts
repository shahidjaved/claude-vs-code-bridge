import { add, Calculator } from './math.js';
import { unusedHelper } from './math.js';

const sum: number = add(1, 2);
const label: string = add(3, 4); // deliberate type error: number is not assignable to string

const calc = new Calculator();
calc.push(sum);
console.log(label, calc.total);
