import { codecLimits, ContractError, validateAlgorithmSpec } from './contract.ts';
import { RUNTIMES } from './types.ts';
import type { AlgorithmSpec, HarnessPlan, Runtime, TypeSpec } from './types.ts';
import { loadTemplate } from './template-loader.cjs';

const template = (name: string) => loadTemplate(name);
const q = (value: unknown) => JSON.stringify(value);
export function cppType(type: TypeSpec): string {
    if (typeof type === 'string') return ({ boolean: 'bool', int32: 'int', int64: 'long long', float64: 'double', string: 'std::string', null: 'std::nullptr_t', void: 'void' })[type];
    if (type.kind === 'array') return `std::vector<${cppType(type.items)}>`;
    if (type.kind === 'nullable') return `std::optional<${cppType(type.value)}>`;
    if (type.kind === 'record') return 'std::map<std::string,cn::Json>';
    return `${type.kind === 'linked_list' ? 'ListNode' : 'TreeNode'}<${cppType(type.items)}>*`;
}
export function javaType(type: TypeSpec, boxed = false): string {
    if (typeof type === 'string') return ({ boolean: boxed ? 'Boolean' : 'boolean', int32: boxed ? 'Integer' : 'int', int64: boxed ? 'Long' : 'long', float64: boxed ? 'Double' : 'double', string: 'String', null: 'Object', void: 'void' })[type];
    if (type.kind === 'array') return `java.util.List<${javaType(type.items, true)}>`;
    if (type.kind === 'nullable') return javaType(type.value, true);
    if (type.kind === 'record') return 'java.util.Map<String,Object>';
    return `${type.kind === 'linked_list' ? 'ListNode' : 'TreeNode'}<${javaType(type.items, true)}>`;
}

function cppRunner(spec: AlgorithmSpec): string {
    const definitions: string[] = []; const ids = new Map<string, number>();
    function codec(type: TypeSpec): number {
        const key = q(type); if (ids.has(key)) return ids.get(key)!;
        const id = ids.size; ids.set(key, id);
        const native = cppType(type);
        let decode: string; let encode: string;
        if (typeof type === 'string') {
            decode = ({ boolean: 'return j.boolean();', int32: 'auto v=j.integer(); if(v < -2147483648LL || v > 2147483647LL) throw std::runtime_error("int32 overflow"); return (int)v;', int64: 'return std::stoll(j.at("$int64").str());', float64: 'return j.number();', string: 'return j.str();', null: 'if(!j.nil()) throw std::runtime_error("Expected null"); return nullptr;', void: '' })[type];
            encode = type === 'int64' ? 'return cn::Json::Object{{"$int64",std::to_string(v)}};' : type === 'void' || type === 'null' ? 'return cn::Json();' : 'return cn::Json(v);';
        } else if (type.kind === 'nullable') {
            const child = codec(type.value); decode = `if(j.nil()) return std::nullopt; return cn_decode_${child}(j);`;
            encode = `if(!v.has_value()) return cn::Json(); return cn_encode_${child}(*v,b,depth+1);`;
        } else if (type.kind === 'record') {
            decode = 'return j.object();'; encode = 'return cn::Json(v);';
        } else {
            const child = codec(type.items); const childType = cppType(type.items);
            if (type.kind === 'array') {
                decode = `${native} values; for(const auto& x:j.array()) values.push_back(cn_decode_${child}(x)); return values;`;
                encode = `cn::Json::Array values; for(const auto& x:v) values.push_back(cn_encode_${child}(x,b,depth+1)); return values;`;
            } else if (type.kind === 'linked_list') {
                decode = `${native} head=nullptr; for(auto it=j.array().rbegin();it!=j.array().rend();++it) head=new ListNode<${childType}>(cn_decode_${child}(*it),head); return head;`;
                encode = `cn::Json::Array values; std::vector<const void*> added; for(auto* node=v;node;node=node->next) { if(!b.active.insert(node).second) throw std::runtime_error("Cyclic list"); added.push_back(node); values.push_back(cn_encode_${child}(node->val,b,depth+1)); } for(auto ptr:added) b.active.erase(ptr); return values;`;
            } else {
                decode = `const auto& values=j.array(); if(values.empty()) return nullptr; auto* root=new TreeNode<${childType}>(cn_decode_${child}(values[0])); std::deque<TreeNode<${childType}>*> queue{root}; size_t index=1; while(!queue.empty()&&index<values.size()){ auto* node=queue.front(); queue.pop_front(); if(index<values.size()&&!values[index].nil()){node->left=new TreeNode<${childType}>(cn_decode_${child}(values[index]));queue.push_back(node->left);}index++;if(index<values.size()&&!values[index].nil()){node->right=new TreeNode<${childType}>(cn_decode_${child}(values[index]));queue.push_back(node->right);}index++;} return root;`;
                encode = `cn::Json::Array values; if(!v) return values; std::deque<TreeNode<${childType}>*> queue{v}; std::vector<const void*> added; while(!queue.empty()){auto* node=queue.front();queue.pop_front();if(!node){values.push_back(cn::Json());continue;}if(!b.active.insert(node).second)throw std::runtime_error("Cyclic tree");added.push_back(node);values.push_back(cn_encode_${child}(node->val,b,depth+1));queue.push_back(node->left);queue.push_back(node->right);}while(!values.empty()&&values.back().nil())values.pop_back();for(auto ptr:added)b.active.erase(ptr);return values;`;
            }
        }
        if (type !== 'void') definitions.push(`${native} cn_decode_${id}(const cn::Json& j){${decode}}\ncn::Json cn_encode_${id}(${native} const& v,cn::Budget& b,int depth=0){cn::touch(b,depth);${encode}}`);
        return id;
    }
    const args = (params: { type: TypeSpec }[], expr: string) => params.map((p, i) => `auto arg${i}=cn_decode_${codec(p.type)}(${expr}.at(${i}));`).join('\n');
    const argNames = (params: unknown[]) => params.map((_, i) => `arg${i}`).join(',');
    const call = (expression: string, returns: TypeSpec) => returns === 'void' ? `${expression}; cn::Json result;` : `auto result_value=${expression}; auto result=cn_encode_${codec(returns)}(result_value,budget);`;
    let body: string;
    if (spec.mode === 'function') {
        const inv = spec.invocation!; const params = spec.parameters!;
        const setup = inv.kind === 'method' && !inv.static ? `${inv.className} instance;` : '';
        const name = inv.kind === 'function' ? inv.functionName : inv.static ? `${inv.className}::${inv.methodName}` : `instance.${inv.methodName}`;
        body = `${args(params, 'input')}\n${setup}\n${call(`${name}(${argNames(params)})`, spec.returns!)}\ncn::Json::Object envelope{{"protocol",1}};`;
        if (spec.mutation?.kind !== 'arguments') body += '\nenvelope["value"]=result;';
        if (spec.mutation && spec.mutation.kind !== 'none') body += `\nenvelope["arguments"]=cn::Json::Array{${spec.mutation.arguments.map((i) => `cn_encode_${codec(params[i].type)}(arg${i},budget)`).join(',')}};`;
        body += '\ncn::output(envelope);';
    } else {
        const params = spec.constructorParameters!;
        body = `${args(params, 'input.at("arguments").at(0)')}\n${spec.className} instance${params.length ? `(${argNames(params)})` : ''};\ncn::Json::Array results{cn::Json()};\nfor(size_t operation=1;operation<input.at("operations").array().size();operation++){\nconst auto name=input.at("operations").at(operation).str();`;
        spec.methods!.forEach((method, i) => {
            body += `\n${i ? 'else ' : ''}if(name==${q(method.name)}){\n${args(method.parameters, 'input.at("arguments").at(operation)')}\n${call(`instance.${method.name}(${argNames(method.parameters)})`, method.returns)}\nresults.push_back(result);}`;
        });
        body += '\nelse throw std::runtime_error("Method outside contract");\n}\ncn::output(cn::Json::Object{{"protocol",1},{"value",results}});';
    }
    const limits = codecLimits(spec.limits);
    return `#define CN_MAX_BYTES ${limits.maxBytes}\n#define CN_MAX_DEPTH ${limits.maxDepth}\n#define CN_MAX_ELEMENTS ${limits.maxElements}\n#define CN_MAX_STRING_BYTES ${limits.maxStringBytes}\n#include "codenavi.hpp"\n#include "submission.cpp"\n${definitions.join('\n')}\nint main(){try{const auto input=cn::input();cn::Budget budget;${body}\nreturn 0;}catch(const std::exception& error){std::cerr<<error.what()<<'\\n';return 1;}}\n`;
}

function javaRunner(spec: AlgorithmSpec): string {
    const types: TypeSpec[] = [];
    const typeExpr = (type: TypeSpec) => { types.push(type); return `types.get(${types.length - 1})`; };
    const arg = (type: TypeSpec, expr: string) => `(${javaType(type, true)})(Object)CN.decode(${expr},${typeExpr(type)})`;
    const args = (params: { type: TypeSpec }[], expr: string) => params.map((p, i) => `${javaType(p.type)} arg${i}=${arg(p.type, `${expr}.get(${i})`)};`).join('\n');
    const names = (params: unknown[]) => params.map((_, i) => `arg${i}`).join(',');
    const call = (expr: string, type: TypeSpec) => type === 'void' ? `${expr};Object result=null;` : `Object result=CN.encode(${expr},${typeExpr(type)});`;
    let body: string;
    if (spec.mode === 'function') {
        const inv = spec.invocation!; const params = spec.parameters!;
        const setup = inv.kind === 'method' && !inv.static ? `${inv.className} instance=new ${inv.className}();` : '';
        const name = inv.kind === 'function' ? `Solution.${inv.functionName}` : inv.static ? `${inv.className}.${inv.methodName}` : `instance.${inv.methodName}`;
        body = `List<Object> input=CN.array(data);${args(params, 'input')}\n${setup}\n${call(`${name}(${names(params)})`, spec.returns!)}\n`;
        if (spec.mutation?.kind !== 'arguments') body += 'envelope.put("value",result);\n';
        if (spec.mutation && spec.mutation.kind !== 'none') body += `envelope.put("arguments",Arrays.asList(${spec.mutation.arguments.map((i) => `CN.encode(arg${i},${typeExpr(params[i].type)})`).join(',')}));\n`;
    } else {
        const params = spec.constructorParameters!;
        body = `Map<String,Object> input=CN.object(data);List<Object> operations=CN.array(input.get("operations")),arguments=CN.array(input.get("arguments"));\n${args(params, 'CN.array(arguments.get(0))')}\n${spec.className} instance=new ${spec.className}(${names(params)});List<Object> results=new ArrayList<>();results.add(null);\nfor(int index=1;index<operations.size();index++){String name=(String)operations.get(index);`;
        spec.methods!.forEach((method, i) => {
            body += `\n${i ? 'else ' : ''}if(name.equals(${q(method.name)})){${method.parameters.map((p, j) => `${javaType(p.type)} methodArg${j}=${arg(p.type, `CN.array(arguments.get(index)).get(${j})`)};`).join('\n')}\n${call(`instance.${method.name}(${method.parameters.map((_, j) => `methodArg${j}`).join(',')})`, method.returns)}results.add(result);}`;
        });
        body += '\nelse throw new IllegalArgumentException("Method outside contract");\n}envelope.put("value",results);';
    }
    const limits = codecLimits(spec.limits);
    const typesJson = q(q(types));
    return `import java.util.*;\npublic class Main{\n@SuppressWarnings("unchecked") public static void main(String[] argv)throws Exception{\nCN.maxBytes=${limits.maxBytes};CN.maxDepth=${limits.maxDepth};CN.maxElements=${limits.maxElements};CN.maxStringBytes=${limits.maxStringBytes};\nList<Object> types=CN.array(new CN.Parser(${typesJson}).parse());Object data=CN.input();Map<String,Object> envelope=new LinkedHashMap<>();envelope.put("protocol",1);\n${body}\nCN.output(envelope);\n}}\n`;
}

/** Generate files only. This API never compiles, imports or executes contestant code. */
export function generateHarness(specValue: AlgorithmSpec, runtime: Runtime, source: string): HarnessPlan {
    const spec = validateAlgorithmSpec(specValue);
    if (!RUNTIMES.includes(runtime)) throw new ContractError('Unsupported runtime');
    if (typeof source !== 'string' || Buffer.byteLength(source) > 262144 || source.includes('\u0000')) throw new ContractError('Invalid source size or encoding');
    const base = { version: 'codenavi-harness/1' as const, runtime };
    if (spec.mode === 'stdin_stdout') {
        if (runtime === 'python') return { ...base, files: { 'submission.py': source }, sourceFile: 'submission.py', entrypoint: 'submission.py', runArgv: ['/usr/bin/python3', '-I', 'submission.py'] };
        if (runtime === 'javascript') return { ...base, files: { 'submission.cjs': source }, sourceFile: 'submission.cjs', entrypoint: 'submission.cjs', runArgv: ['/usr/bin/node', 'submission.cjs'] };
        if (runtime === 'cpp') return { ...base, files: { 'submission.cpp': source }, sourceFile: 'submission.cpp', entrypoint: 'program', compileArgv: ['/usr/bin/g++', '-std=c++17', '-O2', '-pipe', '-o', 'program', 'submission.cpp'], runArgv: ['./program'] };
        return { ...base, files: { 'Main.java': source, 'compile.sh': '#!/bin/sh\nset -eu\n/usr/bin/javac -encoding UTF-8 Main.java\n/usr/bin/jar -J-Djava.io.tmpdir=. --create --file program.jar --main-class Main ./*.class\n' }, sourceFile: 'Main.java', entrypoint: 'program.jar', compileArgv: ['/bin/sh', 'compile.sh'], runArgv: ['/usr/bin/java', '-XX:+UseSerialGC', '-Xmx256m', '-jar', 'program.jar'] };
    }
    const shared = { 'contract.json': q(spec) };
    if (runtime === 'python') return { ...base, files: { ...shared, 'submission.py': source, 'runner.py': template('runner.py') }, sourceFile: 'submission.py', entrypoint: 'runner.py', runArgv: ['/usr/bin/python3', '-I', 'runner.py'], resultFile: 'result.json' };
    if (runtime === 'javascript') return { ...base, files: { ...shared, 'submission.cjs': source, 'runner.cjs': template('runner.cjs') }, sourceFile: 'submission.cjs', entrypoint: 'runner.cjs', runArgv: ['/usr/bin/node', 'runner.cjs'], resultFile: 'result.json' };
    if (runtime === 'cpp') return { ...base, files: { 'submission.cpp': source, 'main.cpp': cppRunner(spec), 'codenavi.hpp': template('codenavi.hpp') }, sourceFile: 'submission.cpp', entrypoint: 'program', compileArgv: ['/usr/bin/g++', '-std=c++17', '-O2', '-pipe', '-o', 'program', 'main.cpp'], runArgv: ['./program'], resultFile: 'result.json' };
    const className = spec.mode === 'class_sequence' ? spec.className! : spec.invocation!.kind === 'function' ? 'Solution' : spec.invocation!.className!;
    if (['Main', 'CN', 'ListNode', 'TreeNode'].includes(className)) throw new ContractError('Class name conflicts with harness support classes');
    const sourceFile = `${className}.java`;
    return { ...base, files: { [sourceFile]: source, 'Main.java': javaRunner(spec), 'CN.java': template('CN.java'), 'compile.sh': `#!/bin/sh\nset -eu\n/usr/bin/javac -encoding UTF-8 Main.java CN.java ${sourceFile}\n/usr/bin/jar -J-Djava.io.tmpdir=. --create --file program.jar --main-class Main ./*.class\n` }, sourceFile, entrypoint: 'program.jar', compileArgv: ['/bin/sh', 'compile.sh'], runArgv: ['/usr/bin/java', '-XX:+UseSerialGC', '-Xmx256m', '-jar', 'program.jar'], resultFile: 'result.json' };
}
