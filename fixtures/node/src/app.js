// @ts-check
import { add } from './math.js';
import { unusedHelper } from './math.js';

/** @type {string} */
const label = add(1, 2); // deliberate type error: number is not assignable to string

console.log(label);
