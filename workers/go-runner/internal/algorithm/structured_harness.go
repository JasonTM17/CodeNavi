package algorithm

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"strings"
)

//go:embed templates/runner.py
var templateRunnerPy string

//go:embed templates/runner.cjs
var templateRunnerCjs string

//go:embed templates/codenavi.hpp
var templateCodeNaviHpp string

//go:embed templates/CN.java
var templateCNJava string

func cppType(t *TypeSpec) string {
	if t.Scalar != "" {
		switch t.Scalar {
		case "boolean":
			return "bool"
		case "int32":
			return "int"
		case "int64":
			return "long long"
		case "float64":
			return "double"
		case "string":
			return "std::string"
		case "null":
			return "std::nullptr_t"
		case "void":
			return "void"
		}
	}
	switch t.Kind {
	case "array":
		return fmt.Sprintf("std::vector<%s>", cppType(t.Items))
	case "nullable":
		return fmt.Sprintf("std::optional<%s>", cppType(t.Value))
	case "record":
		return "std::map<std::string,cn::Json>"
	case "linked_list":
		return fmt.Sprintf("ListNode<%s>*", cppType(t.Items))
	case "binary_tree":
		return fmt.Sprintf("TreeNode<%s>*", cppType(t.Items))
	default:
		return "cn::Json"
	}
}

func javaType(t *TypeSpec, boxed bool) string {
	if t.Scalar != "" {
		switch t.Scalar {
		case "boolean":
			if boxed {
				return "Boolean"
			}
			return "boolean"
		case "int32":
			if boxed {
				return "Integer"
			}
			return "int"
		case "int64":
			if boxed {
				return "Long"
			}
			return "long"
		case "float64":
			if boxed {
				return "Double"
			}
			return "double"
		case "string":
			return "String"
		case "null":
			return "Object"
		case "void":
			return "void"
		}
	}
	switch t.Kind {
	case "array":
		return fmt.Sprintf("java.util.List<%s>", javaType(t.Items, true))
	case "nullable":
		return javaType(t.Value, true)
	case "record":
		return "java.util.Map<String,Object>"
	case "linked_list":
		return fmt.Sprintf("ListNode<%s>", javaType(t.Items, true))
	case "binary_tree":
		return fmt.Sprintf("TreeNode<%s>", javaType(t.Items, true))
	default:
		return "Object"
	}
}

func jsonQuote(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// GenerateCppRunner emits main.cpp mirroring packages/judge-algorithm/src/generator.ts.
func GenerateCppRunner(spec *AlgorithmSpec) (string, error) {
	eff, err := spec.Limits.Effective()
	if err != nil {
		return "", err
	}
	var definitions []string
	ids := map[string]int{}
	var codec func(t *TypeSpec) int
	codec = func(t *TypeSpec) int {
		key := t.CanonicalKey()
		if existing, ok := ids[key]; ok {
			return existing
		}
		id := len(ids)
		ids[key] = id
		native := cppType(t)
		var decodeCode, encodeCode string
		if t.Scalar != "" {
			switch t.Scalar {
			case "boolean":
				decodeCode = "return j.boolean();"
				encodeCode = "return cn::Json(v);"
			case "int32":
				decodeCode = `auto v=j.integer(); if(v < -2147483648LL || v > 2147483647LL) throw std::runtime_error("int32 overflow"); return (int)v;`
				encodeCode = "return cn::Json(v);"
			case "int64":
				decodeCode = `return std::stoll(j.at("$int64").str());`
				encodeCode = `return cn::Json::Object{{"$int64",std::to_string(v)}};`
			case "float64":
				decodeCode = "return j.number();"
				encodeCode = "return cn::Json(v);"
			case "string":
				decodeCode = "return j.str();"
				encodeCode = "return cn::Json(v);"
			case "null":
				decodeCode = `if(!j.nil()) throw std::runtime_error("Expected null"); return nullptr;`
				encodeCode = "return cn::Json();"
			case "void":
				decodeCode = ""
				encodeCode = "return cn::Json();"
			}
		} else {
			switch t.Kind {
			case "nullable":
				child := codec(t.Value)
				decodeCode = fmt.Sprintf("if(j.nil()) return std::nullopt; return cn_decode_%d(j);", child)
				encodeCode = fmt.Sprintf("if(!v.has_value()) return cn::Json(); return cn_encode_%d(*v,b,depth+1);", child)
			case "record":
				decodeCode = "return j.object();"
				encodeCode = "return cn::Json(v);"
			case "array":
				child := codec(t.Items)
				decodeCode = fmt.Sprintf("%s values; for(const auto& x:j.array()) values.push_back(cn_decode_%d(x)); return values;", native, child)
				encodeCode = fmt.Sprintf("cn::Json::Array values; for(const auto& x:v) values.push_back(cn_encode_%d(x,b,depth+1)); return values;", child)
			case "linked_list":
				child := codec(t.Items)
				childType := cppType(t.Items)
				decodeCode = fmt.Sprintf("%s head=nullptr; for(auto it=j.array().rbegin();it!=j.array().rend();++it) head=new ListNode<%s>(cn_decode_%d(*it),head); return head;", native, childType, child)
				encodeCode = fmt.Sprintf(`cn::Json::Array values; std::vector<const void*> added; for(auto* node=v;node;node=node->next) { if(!b.active.insert(node).second) throw std::runtime_error("Cyclic list"); added.push_back(node); values.push_back(cn_encode_%d(node->val,b,depth+1)); } for(auto ptr:added) b.active.erase(ptr); return values;`, child)
			case "binary_tree":
				child := codec(t.Items)
				childType := cppType(t.Items)
				decodeCode = fmt.Sprintf(`const auto& values=j.array(); if(values.empty()) return nullptr; auto* root=new TreeNode<%s>(cn_decode_%d(values[0])); std::deque<TreeNode<%s>*> queue{root}; size_t index=1; while(!queue.empty()&&index<values.size()){ auto* node=queue.front(); queue.pop_front(); if(index<values.size()&&!values[index].nil()){node->left=new TreeNode<%s>(cn_decode_%d(values[index]));queue.push_back(node->left);}index++;if(index<values.size()&&!values[index].nil()){node->right=new TreeNode<%s>(cn_decode_%d(values[index]));queue.push_back(node->right);}index++;} return root;`, childType, child, childType, childType, child, childType, child)
				encodeCode = fmt.Sprintf(`cn::Json::Array values; if(!v) return values; std::deque<TreeNode<%s>*> queue{v}; std::vector<const void*> added; while(!queue.empty()){auto* node=queue.front();queue.pop_front();if(!node){values.push_back(cn::Json());continue;}if(!b.active.insert(node).second)throw std::runtime_error("Cyclic tree");added.push_back(node);values.push_back(cn_encode_%d(node->val,b,depth+1));queue.push_back(node->left);queue.push_back(node->right);}while(!values.empty()&&values.back().nil())values.pop_back();for(auto ptr:added)b.active.erase(ptr);return values;`, childType, child)
			}
		}
		if t.Scalar != "void" {
			definitions = append(definitions, fmt.Sprintf("%s cn_decode_%d(const cn::Json& j){%s}\ncn::Json cn_encode_%d(%s const& v,cn::Budget& b,int depth=0){cn::touch(b,depth);%s}", native, id, decodeCode, id, native, encodeCode))
		}
		return id
	}

	buildArgs := func(params []Parameter, expr string) string {
		lines := make([]string, len(params))
		for i, p := range params {
			pt := p.Type
			lines[i] = fmt.Sprintf("auto arg%d=cn_decode_%d(%s.at(%d));", i, codec(&pt), expr, i)
		}
		return strings.Join(lines, "\n")
	}
	argNames := func(n int) string {
		names := make([]string, n)
		for i := 0; i < n; i++ {
			names[i] = fmt.Sprintf("arg%d", i)
		}
		return strings.Join(names, ",")
	}
	callExpr := func(expr string, ret *TypeSpec) string {
		if ret.IsVoid() {
			return fmt.Sprintf("%s; cn::Json result;", expr)
		}
		return fmt.Sprintf("auto result_value=%s; auto result=cn_encode_%d(result_value,budget);", expr, codec(ret))
	}

	var body string
	if spec.Mode == "function" {
		inv := spec.Invocation
		setup := ""
		var target string
		if inv.Kind == "function" {
			target = inv.FunctionName
		} else if inv.Static {
			target = inv.ClassName + "::" + inv.MethodName
		} else {
			setup = inv.ClassName + " instance;"
			target = "instance." + inv.MethodName
		}
		body = fmt.Sprintf("%s\n%s\n%s\ncn::Json::Object envelope{{\"protocol\",1}};",
			buildArgs(spec.Parameters, "input"), setup, callExpr(fmt.Sprintf("%s(%s)", target, argNames(len(spec.Parameters))), spec.Returns))
		mutKind := "none"
		if spec.Mutation != nil && spec.Mutation.Kind != "" {
			mutKind = spec.Mutation.Kind
		}
		if mutKind != "arguments" {
			body += "\nenvelope[\"value\"]=result;"
		}
		if mutKind != "none" {
			encArgs := make([]string, len(spec.Mutation.Arguments))
			for i, pIdx := range spec.Mutation.Arguments {
				pt := spec.Parameters[pIdx].Type
				encArgs[i] = fmt.Sprintf("cn_encode_%d(arg%d,budget)", codec(&pt), pIdx)
			}
			body += fmt.Sprintf("\nenvelope[\"arguments\"]=cn::Json::Array{%s};", strings.Join(encArgs, ","))
		}
		body += "\ncn::output(envelope);"
	} else {
		ctorCall := ""
		if len(spec.ConstructorParameters) > 0 {
			ctorCall = fmt.Sprintf("(%s)", argNames(len(spec.ConstructorParameters)))
		}
		var sb strings.Builder
		sb.WriteString(buildArgs(spec.ConstructorParameters, `input.at("arguments").at(0)`))
		sb.WriteString(fmt.Sprintf("\n%s instance%s;\ncn::Json::Array results{cn::Json()};\nfor(size_t operation=1;operation<input.at(\"operations\").array().size();operation++){\nconst auto name=input.at(\"operations\").at(operation).str();", spec.ClassName, ctorCall))
		for i, m := range spec.Methods {
			prefix := ""
			if i > 0 {
				prefix = "else "
			}
			rt := m.Returns
			sb.WriteString(fmt.Sprintf("\n%sif(name==%s){\n%s\n%s\nresults.push_back(result);}",
				prefix, jsonQuote(m.Name), buildArgs(m.Parameters, `input.at("arguments").at(operation)`), callExpr(fmt.Sprintf("instance.%s(%s)", m.Name, argNames(len(m.Parameters))), &rt)))
		}
		sb.WriteString("\nelse throw std::runtime_error(\"Method outside contract\");\n}\ncn::output(cn::Json::Object{{\"protocol\",1},{\"value\",results}});")
		body = sb.String()
	}

	return fmt.Sprintf("#define CN_MAX_BYTES %d\n#define CN_MAX_DEPTH %d\n#define CN_MAX_ELEMENTS %d\n#define CN_MAX_STRING_BYTES %d\n#include \"codenavi.hpp\"\n#include \"submission.cpp\"\n%s\nint main(){try{const auto input=cn::input();cn::Budget budget;%s\nreturn 0;}catch(const std::exception& error){std::cerr<<error.what()<<'\\n';return 1;}}\n",
		eff.MaxBytes, eff.MaxDepth, eff.MaxElements, eff.MaxStringBytes, strings.Join(definitions, "\n"), body), nil
}

// GenerateJavaRunner emits Main.java mirroring packages/judge-algorithm/src/generator.ts.
func GenerateJavaRunner(spec *AlgorithmSpec) (string, error) {
	eff, err := spec.Limits.Effective()
	if err != nil {
		return "", err
	}
	var types []TypeSpec
	typeExpr := func(t *TypeSpec) string {
		types = append(types, *t)
		return fmt.Sprintf("types.get(%d)", len(types)-1)
	}
	argExpr := func(t *TypeSpec, expr string) string {
		return fmt.Sprintf("(%s)(Object)CN.decode(%s,%s)", javaType(t, true), expr, typeExpr(t))
	}
	buildArgs := func(params []Parameter, expr, varPrefix string) string {
		lines := make([]string, len(params))
		for i, p := range params {
			pt := p.Type
			lines[i] = fmt.Sprintf("%s %s%d=%s;", javaType(&pt, false), varPrefix, i, argExpr(&pt, fmt.Sprintf("%s.get(%d)", expr, i)))
		}
		return strings.Join(lines, "\n")
	}
	names := func(n int, varPrefix string) string {
		out := make([]string, n)
		for i := 0; i < n; i++ {
			out[i] = fmt.Sprintf("%s%d", varPrefix, i)
		}
		return strings.Join(out, ",")
	}
	callExpr := func(expr string, ret *TypeSpec) string {
		if ret.IsVoid() {
			return fmt.Sprintf("%s;Object result=null;", expr)
		}
		return fmt.Sprintf("Object result=CN.encode(%s,%s);", expr, typeExpr(ret))
	}

	var body string
	if spec.Mode == "function" {
		inv := spec.Invocation
		setup := ""
		var target string
		if inv.Kind == "function" {
			target = "Solution." + inv.FunctionName
		} else if inv.Static {
			target = inv.ClassName + "." + inv.MethodName
		} else {
			setup = fmt.Sprintf("%s instance=new %s();", inv.ClassName, inv.ClassName)
			target = "instance." + inv.MethodName
		}
		var sb strings.Builder
		sb.WriteString("List<Object> input=CN.array(data);")
		sb.WriteString(buildArgs(spec.Parameters, "input", "arg"))
		sb.WriteString("\n" + setup + "\n")
		sb.WriteString(callExpr(fmt.Sprintf("%s(%s)", target, names(len(spec.Parameters), "arg")), spec.Returns))
		sb.WriteString("\n")
		mutKind := "none"
		if spec.Mutation != nil && spec.Mutation.Kind != "" {
			mutKind = spec.Mutation.Kind
		}
		if mutKind != "arguments" {
			sb.WriteString("envelope.put(\"value\",result);\n")
		}
		if mutKind != "none" {
			encArgs := make([]string, len(spec.Mutation.Arguments))
			for i, pIdx := range spec.Mutation.Arguments {
				pt := spec.Parameters[pIdx].Type
				encArgs[i] = fmt.Sprintf("CN.encode(arg%d,%s)", pIdx, typeExpr(&pt))
			}
			sb.WriteString(fmt.Sprintf("envelope.put(\"arguments\",Arrays.asList(%s));\n", strings.Join(encArgs, ",")))
		}
		body = sb.String()
	} else {
		var sb strings.Builder
		sb.WriteString("Map<String,Object> input=CN.object(data);List<Object> operations=CN.array(input.get(\"operations\")),arguments=CN.array(input.get(\"arguments\"));\n")
		sb.WriteString(buildArgs(spec.ConstructorParameters, "CN.array(arguments.get(0))", "arg"))
		sb.WriteString(fmt.Sprintf("\n%s instance=new %s(%s);List<Object> results=new ArrayList<>();results.add(null);\nfor(int index=1;index<operations.size();index++){String name=(String)operations.get(index);", spec.ClassName, spec.ClassName, names(len(spec.ConstructorParameters), "arg")))
		for i, m := range spec.Methods {
			prefix := ""
			if i > 0 {
				prefix = "else "
			}
			rt := m.Returns
			sb.WriteString(fmt.Sprintf("\n%sif(name.equals(%s)){%s\n%sresults.add(result);}",
				prefix, jsonQuote(m.Name), buildArgs(m.Parameters, "CN.array(arguments.get(index))", "methodArg"), callExpr(fmt.Sprintf("instance.%s(%s)", m.Name, names(len(m.Parameters), "methodArg")), &rt)))
		}
		sb.WriteString("\nelse throw new IllegalArgumentException(\"Method outside contract\");\n}envelope.put(\"value\",results);")
		body = sb.String()
	}

	typesJSON := jsonQuote(jsonQuote(types))
	return fmt.Sprintf("import java.util.*;\npublic class Main{\n@SuppressWarnings(\"unchecked\") public static void main(String[] argv)throws Exception{\nCN.maxBytes=%d;CN.maxDepth=%d;CN.maxElements=%d;CN.maxStringBytes=%d;\nList<Object> types=CN.array(new CN.Parser(%s).parse());Object data=CN.input();Map<String,Object> envelope=new LinkedHashMap<>();envelope.put(\"protocol\",1);\n%s\nCN.output(envelope);\n}}\n",
		eff.MaxBytes, eff.MaxDepth, eff.MaxElements, eff.MaxStringBytes, typesJSON, body), nil
}
