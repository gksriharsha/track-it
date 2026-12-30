/** Run with node src/lib/homeDish.test.ts. */
import { homeDishPrompt, parseHomeDish, parseUnifiedDishes } from "./homeDish.ts";

function check(ok: boolean, name: string) {
  if (!ok) throw new Error(name);
}

function read(raw: string) {
  const r = parseHomeDish(raw);
  if (!r.ok) throw new Error(r.error);
  return r;
}

const prompt = homeDishPrompt("  Dal with spinach  ");
check(prompt.endsWith("Dal with spinach"), "include the user's description");
check(prompt.includes("100 g") && prompt.includes("excluding the bowl"), "ask for a net cooked basis");
check(!parseHomeDish(prompt).ok, "an unfilled template is never a dish");
const template = JSON.parse(prompt.slice(prompt.indexOf("{"), prompt.lastIndexOf("}") + 1));
const complete = Object.fromEntries(Object.entries(template).map(([key, v]) => [key, v === null ? 1 : v]));
const all = read(JSON.stringify(complete)).dish;
check(all.nutrients.length === 15 && !all.ignored.length, "every nutrient in the template is recognised");

const reply = read('Here you go.\n```json\n{"name":"Dal","grams":800,"calories":960,"protein_g":44,' +
  '"fat_g":0,"sodium_mg":null,"assumptions":"Light oil","restaurant":"Ignored"}\n```');
check(reply.dish.name === "Dal" && reply.dish.place === null, "a home meal carries no restaurant");
check(reply.dish.grams === 800 && reply.assumptions === "Light oil", "retain cooked weight and assumptions");
check(reply.dish.nutrients.length === 3, "unknown sodium stays absent");
check(reply.dish.nutrients[0].amount === 960, "unscaled whole dish energy");
check(reply.dish.nutrients[2].amount === 0, "explicit zero stays zero");
check(reply.dish.ignored.length === 0, "prompt fields are recognised");

const panel = read('{"dish":"Stew","nutrition":{"per_100g":{"kcal":90,"sodium_g":0.25,"fibre":"5 g"}}}');
check(panel.dish.grams === 100 && panel.dish.nutrients[1].amount === 250, "nested per 100 g and unit conversion");
check(read('{"nutrition_per_100_g":{"calories":120}}').dish.grams === 100, "unit in the heading");
check(read('{"basis":"per 100g","calories":120}').dish.grams === 100, "explicit basis");
check(read('{"nutrition_basis":"100 g","calories":120}').dish.grams === 100, "explicit weight string");
check(read('{"total_cooked_weight_g":600,"totals":{"calories":660}}').dish.grams === 600, "cooked total weight");
check(read('{"cookedWeightG":"600 g","calories":660}').dish.grams === 600, "camel case");
check(read('{"basis_g":420,"calories":500}').dish.grams === 420, "basis in grams");
check(read('{"total_cooked_weight_grams":420,"calories":500}').dish.grams === 420, "spelled-out weight");
check(read('{"yield":4,"calories":500}').dish.grams === null, "yield may be a count of servings");
check(read('{"cooked_yield_g":420,"calories":500}').dish.grams === 420, "yield in grams");
check(read('{"foods":[{"grams":210,"calories":250}]}').dish.grams === 210, "one wrapped estimate");

const missing = read('{"name":"Rice","calories":110,"fat_g":"2–4","ingredients":[{"grams":12,"protein_g":3}]}');
check(missing.dish.grams === null && missing.dish.nutrients.length === 1, "never substitute raw ingredient weights");
check(missing.dish.ignored.includes("fat_g"), "flag values that cannot be used");
check(read('{"calories":30,"grams":0}').dish.grams === null, "zero weight requires correction");
check(read('{"calories":30,"weight":"1 kg"}').dish.grams === null, "never read kilograms as grams");
check(read('{"calories":30,"sodium_g":0.3,"sodium_mg":300}').dish.nutrients.length === 2,
  "equal values in different units count once");
check(read('{"assumptions":["Boiled.","Little oil."],"calories":30}').assumptions === "Boiled. Little oil.",
  "show a list of assumptions");
check(!parseHomeDish('{"grams":600,"per_100g":{"calories":140}}').ok, "conflicting mass");
check(!parseHomeDish('{"calories":600,"per_100g":{"fat_g":2}}').ok, "mixed basis");
check(!parseHomeDish('{"total_cooked_weight_g":600,"per_portion":{"calories":150}}').ok, "portion is not the batch");
check(!parseHomeDish('{"batch_grams":600,"basis":"per serving","calories":150}').ok, "serving basis with batch grams");
check(read('{"serving_weight_g":120,"per_serving":{"calories":150}}').dish.grams === 120, "explicit serving weight");
check(read('{"basis":"per serving","portion_weight_g":120,"calories":150}').dish.grams === 120, "serving basis");
check(read('{"per_portion":{"grams":120,"calories":150}}').dish.grams === 120, "self-contained portion");
check(!parseHomeDish('{"grams":100,"cooked_weight_g":400,"calories":520}').ok, "conflicting weights");
check(!parseHomeDish('{"calories":120,"nutrition":{"energy_kcal":260}}').ok, "conflicting nutrient aliases");
check(!parseHomeDish('[{"calories":20},{"calories":50}]').ok, "multiple dishes need separate portions");
check(!parseHomeDish('{"name":"Rice","grams":200,"calories":null}').ok, "no nutrient estimates");
check(!parseHomeDish('{"calories":"-20"}').ok, "negative is never an estimate");
check(!parseHomeDish('{"fat_g":').ok, "truncated input");

// Unified multi-dish + restaurant/place parsing
const multi = parseUnifiedDishes('```json\n[{"name":"Paneer Tikka","restaurant":"Tandoor","grams":250,"calories":450,"protein_g":28},{"name":"Naan","per_100g":{"calories":290,"carbs_g":50}}]\n```');
check(multi.ok && multi.dishes.length === 2, "unified parser accepts multiple dishes");
if (multi.ok) {
  check(multi.dishes[0].dish.name === "Paneer Tikka" && multi.dishes[0].dish.place === "Tandoor", "unified parser preserves place");
  check(multi.dishes[0].dish.grams === 250 && multi.dishes[0].dish.nutrients[0].amount === 450, "first dish keeps batch grams");
  check(multi.dishes[1].dish.name === "Naan" && multi.dishes[1].dish.grams === 100, "second dish resolves per_100g to 100 g");
}
const wrappedMulti = parseUnifiedDishes('{"dishes":[{"name":"Chole","grams":200,"calories":320},{"name":"Rice","grams":150,"calories":195}]}');
check(wrappedMulti.ok && wrappedMulti.dishes.length === 2, "unified parser unwraps dishes array");
const badMulti = parseUnifiedDishes('[{"name":"Dal","grams":100,"calories":120},{"name":"Bad","grams":100,"calories":null}]');
check(!badMulti.ok && badMulti.error.startsWith("Dish 2:"), "unified parser identifies which dish failed");

// Dirty clipboard JSON: HTML entities (&#x20;, &quot;), Markdown hard line breaks ({\), escaped underscores (\_), smart quotes, trailing comma
const dirtyCookie = `{\\
&#x20;&quot;name&quot;: “Peanut Butter Chip Cookie (estimated)”,\\
&#x20;"restaurant": "Insomnia Cookies",\\
&#x20;"grams": 54,\\
&#x20;"calories": 260,\\
&#x20;"protein\\_g": 4,\\
&#x20;"carbs\\_g": 28,\\
&#x20;"fat\\_g": 16,\\
&#x20;"saturated\\_fat\\_g": 7,\\
&#x20;"trans\\_fat\\_g": 0,\\
&#x20;"fiber\\_g": 1,\\
&#x20;"sugars\\_g": 18,\\
&#x20;"added\\_sugars\\_g": 17,\\
&#x20;"sodium\\_mg": 200,\\
&#x20;"cholesterol\\_mg": 20,\\
&#x20;"potassium\\_mg": 123,\\
&#x20;"calcium\\_mg": 28,\\
&#x20;"iron\\_mg": 1,\\
&#x20;"vitamin\\_d\\_mcg": 0.1,\\
}`;
const cleanedCookie = parseUnifiedDishes(dirtyCookie);
check(cleanedCookie.ok && cleanedCookie.dishes.length === 1, "dirty clipboard cookie JSON parses cleanly");
if (cleanedCookie.ok) {
  const c = cleanedCookie.dishes[0].dish;
  check(c.name === "Peanut Butter Chip Cookie (estimated)", "cookie name preserved");
  check(c.place === "Insomnia Cookies", "cookie restaurant preserved");
  check(c.grams === 54, "cookie weight preserved");
  check(c.nutrients.length === 15, `all 15 nutrients parsed (got ${c.nutrients.length})`);
}

console.log("homeDish: all checks passed");
