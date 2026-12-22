import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("map_remove_churn");

// Every key range here is small next to the operation count, so clusters
// form, wrap past the end of the table and are shifted back on removal. A
// list of values per key is the model each answer is checked against.
const FUNCS = `
func model_get = (ref List<int> model, int k, out int) {
	if k >= 0 && k < model.length {
		return model.at(k)
	}
	return -2
}

func model_set = (ref List<int> model, int k, int value) {
	if k >= 0 && k < model.length {
		model.set(k, value)
	}
}
func churn_map = (int keys: keys > 0, int rounds, out int) {
	var m = Map<int, int>()
	var model = List<int>()
	for k of 0..keys {
		model.push(-1)
	}
	var seed = 7
	var live = 0
	var bad = 0
	for r of 0..rounds {
		seed = (1103515245 * seed + 12345) & 2147483647
		const k = (seed >> 8) % keys
		const had = model_get(ref model, k)
		if (seed >> 4) & 3 == 0 {
			m.set(k, r)
			model_set(ref model, k, r)
			if had < 0 {
				live += 1
			}
		} else {
			m.remove(k)
			model_set(ref model, k, -1)
			if had >= 0 {
				live -= 1
			}
		}
		if r % 64 == 0 {
			for j of 0..keys {
				if m.get_or(j, -1) != model_get(ref model, j) {
					bad += 1
				}
			}
		}
		if m.length != live {
			bad += 1
		}
	}
	return bad
}

func churn_set = (int keys: keys > 0, int rounds, out int) {
	var s = Set<int>()
	var model = List<int>()
	for k of 0..keys {
		model.push(0)
	}
	var seed = 11
	var bad = 0
	for r of 0..rounds {
		seed = (1103515245 * seed + 12345) & 2147483647
		const k = (seed >> 8) % keys
		if (seed >> 4) & 1 == 0 {
			s.add(k)
			model_set(ref model, k, 1)
		} else {
			s.remove(k)
			model_set(ref model, k, 0)
		}
		if r % 64 == 0 {
			for j of 0..keys {
				if s.has(j) != (model_get(ref model, j) == 1) {
					bad += 1
				}
			}
		}
	}
	return bad
}
`;

describe("map and set removal", () => {
	batch.test(
		"entries stay reachable through wrapped, shifted clusters",
		FUNCS +
			`
Console.write_line("\\{churn_map(6, 3000)} \\{churn_map(40, 6000)} \\{churn_map(700, 9000)}")
Console.write_line("\\{churn_set(6, 3000)} \\{churn_set(12, 6000)} \\{churn_set(700, 9000)}")
`,
		"map_remove_churn",
		"0 0 0\n0 0 0\n",
	);
});
