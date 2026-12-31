package algorithm

import "encoding/json"

// buildStructuredContractJSON emits the guest contract.json. It always carries
// the effective codec limits so Python/JS runners enforce the same bounds as Go.
func buildStructuredContractJSON(spec *AlgorithmSpec, eff CodecLimits) ([]byte, error) {
	var contractMap map[string]any
	if len(spec.Raw) > 0 {
		if err := json.Unmarshal(spec.Raw, &contractMap); err != nil {
			return nil, err
		}
	} else {
		contractMap = map[string]any{
			"version":    spec.Version,
			"mode":       spec.Mode,
			"comparison": spec.Comparison,
		}
		if spec.Mode == "function" {
			params := spec.Parameters
			if params == nil {
				params = []Parameter{}
			}
			contractMap["invocation"] = spec.Invocation
			contractMap["parameters"] = params
			contractMap["returns"] = spec.Returns
			if spec.Mutation != nil {
				contractMap["mutation"] = spec.Mutation
			}
		} else {
			ctorParams := spec.ConstructorParameters
			if ctorParams == nil {
				ctorParams = []Parameter{}
			}
			methods := make([]MethodSpec, len(spec.Methods))
			for i, m := range spec.Methods {
				if m.Parameters == nil {
					m.Parameters = []Parameter{}
				}
				methods[i] = m
			}
			contractMap["className"] = spec.ClassName
			contractMap["constructorParameters"] = ctorParams
			contractMap["methods"] = methods
		}
	}
	contractMap["limits"] = eff
	return json.Marshal(contractMap)
}
