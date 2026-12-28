"""Regenerate original public development exercises; does not execute their sources."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4] / 'content' / 'problems' / 'algorithms'
RUNTIMES = ['cpp', 'python', 'java', 'javascript']


def existing_problem_ids():
    catalog_path = ROOT / 'catalog.json'
    if not catalog_path.exists():
        return {}
    catalog = json.loads(catalog_path.read_text(encoding='utf-8'))
    return {item['slug']: item['problemId'] for item in catalog.get('problems', []) if 'slug' in item and 'problemId' in item}


PROBLEM_IDS = existing_problem_ids()


def next_problem_id():
    used = list(PROBLEM_IDS.values())
    for catalog_path in (ROOT.parent).glob('*/catalog.json'):
        try:
            entries = json.loads(catalog_path.read_text(encoding='utf-8')).get('problems', [])
        except (OSError, ValueError):
            continue
        used.extend(item['problemId'] for item in entries if 'problemId' in item)
    return max(used, default=0) + 1


def problem_id(slug):
    if slug not in PROBLEM_IDS:
        PROBLEM_IDS[slug] = next_problem_id()
    return PROBLEM_IDS[slug]
LIMITS = dict(cpuMs=2000, wallMs=6000, memoryMb=512, pids=64, outputBytes=1048576, compileMs=20000, maxSourceBytes=262144)
A = lambda item: {'kind':'array','items':item}
L = lambda item: {'kind':'linked_list','items':item}
T = lambda item: {'kind':'binary_tree','items':item}
I64 = lambda n: {'$int64':str(n)}
P = lambda name, typ: {'name':name,'type':typ}

def cpp_type(t):
    if isinstance(t,str): return dict(boolean='bool',int32='int',int64='long long',float64='double',string='string',null='nullptr_t',void='void')[t]
    if t['kind']=='array': return 'vector<'+cpp_type(t['items'])+'>'
    if t['kind']=='nullable': return 'optional<'+cpp_type(t['value'])+'>'
    if t['kind']=='record': return 'map<string,cn::Json>'
    return ('ListNode' if t['kind']=='linked_list' else 'TreeNode')+'<'+cpp_type(t['items'])+'>*'

def java_type(t,boxed=False):
    if isinstance(t,str): return dict(boolean='Boolean' if boxed else 'boolean',int32='Integer' if boxed else 'int',int64='Long' if boxed else 'long',float64='Double' if boxed else 'double',string='String',null='Object',void='void')[t]
    if t['kind']=='array': return 'List<'+java_type(t['items'],True)+'>'
    if t['kind']=='nullable': return java_type(t['value'],True)
    if t['kind']=='record': return 'Map<String,Object>'
    return ('ListNode' if t['kind']=='linked_list' else 'TreeNode')+'<'+java_type(t['items'],True)+'>'

def wrap_function(name, params, result, body, cpp_headers=()):
    names=', '.join(p['name'] for p in params)
    cpp_prefix=''.join(f'#include <{h}>\n' for h in cpp_headers)
    return {
        'python':'class Solution:\n    def '+name+'(self'+(', '+names if names else '')+'):\n'+''.join('        '+line+'\n' for line in body['python'].splitlines()),
        'javascript':'class Solution {\n  '+name+'('+names+') {\n'+body['javascript']+'\n  }\n}\nmodule.exports = { Solution };\n',
        'cpp':cpp_prefix+'using namespace std;\nclass Solution { public:\n'+cpp_type(result)+' '+name+'('+', '.join(cpp_type(p['type'])+('& ' if isinstance(p['type'],dict) and p['type']['kind']=='array' else ' ')+p['name'] for p in params)+') {\n'+body['cpp']+'\n}\n};\n',
        'java':'import java.util.*;\nclass Solution {\npublic '+java_type(result)+' '+name+'('+', '.join(java_type(p['type'])+' '+p['name'] for p in params)+') {\n'+body['java']+'\n}\n}\n',
    }

def default_body(t):
    if t=='void': vals=('return','return;','return;','return;')
    elif t=='boolean': vals=('return False','return false;','return false;','return false;')
    elif t=='string': vals=('return ""','return "";','return "";','return "";')
    elif t=='int64': vals=('return 0','return 0n;','return 0LL;','return 0L;')
    elif isinstance(t,dict):
        if t['kind']=='array': vals=('return []','return [];','return {};','return new ArrayList<>();')
        else: vals=('return None','return null;','return nullptr;','return null;')
    else: vals=('return 0','return 0;','return 0;','return 0;')
    return dict(zip(['python','javascript','cpp','java'],vals))

CATALOG=[]
def save(slug,title,spec,statement,editorial,tags,cases,refs,starters,mutants,difficulty='medium'):
    directory=ROOT/slug; directory.mkdir(exist_ok=True)
    tests=[{'id':f'case-{i+1:02}','input':case[0],'expected':case[1],'hidden':i>0} for i,case in enumerate(cases)]
    manifest={'contractVersion':1,'title':title,'statement':{'vi':statement+'\n\n## Giao thức\n'+('Đọc stdin và ghi stdout. Không in lời giải thích vào stdout.' if spec['mode']=='stdin_stdout' else 'Dùng signature và starter code theo ngôn ngữ. int64 được truyền qua JSON dạng {"$int64":"số thập phân"}; trong JavaScript dùng BigInt. Danh sách liên kết dùng ListNode.val/next; cây dùng TreeNode.val/left/right. Dữ liệu mẫu hiển thị theo wire format.')},'mode':spec['mode'],'runtimes':RUNTIMES,'difficulty':difficulty,'tags':tags,'limits':LIMITS,'algorithm':spec,'samples':[{'input':cases[0][0],'expected':cases[0][1]}],'testcases':tests,'starterCode':starters,'referenceSolutions':refs,'mutantSolutions':{r:[mutants[r]] for r in RUNTIMES},'editorial':{'vi':editorial},'provenance':{'author':'CodeNavi project','license':'CC0-1.0','origin':'Original exercise, synthetic fixtures and reference code authored for CodeNavi; not copied from a contest bank.'}}
    (directory/'problem.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    (directory/'README.md').write_text(f'# {title}\n\n{statement}\n\n## Hướng giải\n\n{editorial}\n\n## Nguồn gốc và trạng thái\n\nNội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.\n',encoding='utf-8')
    CATALOG.append({'problemId':problem_id(slug),'slug':slug,'title':title,'mode':spec['mode'],'testcases':len(cases),'status':'draft-unverified'})

def function(slug,title,name,params,result,statement,editorial,tags,cases,body,comparison=None,mutation=None,difficulty='medium',cpp_headers=()):
    spec={'version':1,'mode':'function','invocation':{'kind':'method','className':'Solution','methodName':name},'parameters':params,'returns':result,'comparison':comparison or {'kind':'exact'}}
    if mutation: spec['mutation']=mutation
    starters=wrap_function(name,params,result,dict(python='raise NotImplementedError("Implement the required method")',javascript='throw new Error("Implement the required method");',cpp='throw logic_error("Implement the required method");',java='throw new UnsupportedOperationException("Implement the required method");'))
    save(slug,title,spec,statement,editorial,tags,cases,wrap_function(name,params,result,body,cpp_headers),starters,wrap_function(name,params,result,default_body(result)),difficulty)

# 01–04 retain native stdin/stdout conventions and integer precision.
stdio_starters={
'python':'import sys\n\ndef solve():\n    # Read input and write only the required result.\n    pass\n\nif __name__ == "__main__":\n    solve()\n',
'javascript':"'use strict';\nconst input = require('node:fs').readFileSync(0, 'utf8');\n// Parse input and write the required result.\n",
'cpp':'#include <bits/stdc++.h>\nusing namespace std;\nint main(){ios::sync_with_stdio(false);cin.tie(nullptr); /* Implement here. */}\n',
'java':'import java.util.*;\npublic class Main { public static void main(String[] args){ Scanner in=new Scanner(System.in); /* Implement here. */ } }\n'}
stdio_mutants={'python':'print(0)\n','javascript':'console.log(0);\n','cpp':'#include <iostream>\nint main(){std::cout<<0<<"\\n";}\n','java':'public class Main {public static void main(String[] x){System.out.println(0);}}\n'}

def stdio(slug,title,statement,editorial,tags,cases,refs,difficulty='medium'):
    save(slug,title,{'version':1,'mode':'stdin_stdout','comparison':{'kind':'tokens'}},statement,editorial,tags,cases,refs,stdio_starters,stdio_mutants,difficulty)

stdio('01-warehouse-totals','Tổng kiện hàng tại các kho','Cho n số nguyên mô tả chênh lệch kiện hàng của n kho. Tính tổng có dấu.\n\n**Input:** dòng đầu n; tiếp theo n số nguyên. **Output:** một số nguyên là tổng.\n\n**Giới hạn:** 0 ≤ n ≤ 100000; |aᵢ| ≤ 10¹²; tổng nằm trong int64. JavaScript cần BigInt.', 'Cộng dồn bằng số nguyên 64 bit. Độ phức tạp O(n), bộ nhớ phụ O(1). Mutant luôn trả 0 bị loại bởi tổng dương, âm và tổng vượt 2^53.', ['array','int64','stdin'], [('4\n7 -3 0 9\n','13\n'),('0\n','0\n'),('3\n-7 -4 -1\n','-12\n'),('10\n'+' '.join(['1000000000000']*10)+'\n','10000000000000\n'),('9009\n'+' '.join(['1000000000000']*9008+['1'])+'\n','9008000000000001\n')], {
'python':'import sys\na=list(map(int,sys.stdin.buffer.read().split()));print(sum(a[1:1+a[0]]))\n',
'javascript':"const a=require('fs').readFileSync(0,'utf8').trim().split(/\\s+/);const n=Number(a[0]);let s=0n;for(let i=1;i<=n;i++)s+=BigInt(a[i]);console.log(s.toString());\n",
'cpp':'#include <bits/stdc++.h>\nusing namespace std;int main(){int n;cin>>n;long long s=0,x;while(n--){cin>>x;s+=x;}cout<<s<<"\\n";}\n',
'java':'import java.util.*;public class Main{public static void main(String[] args){Scanner in=new Scanner(System.in);int n=in.nextInt();long s=0;while(n-->0)s+=in.nextLong();System.out.println(s);}}\n'})

stdio('02-delivery-windows','Ghép lịch giao hàng','Cho n đoạn thời gian đóng [l,r]. Hợp nhất các đoạn giao nhau hoặc chạm nhau. In các đoạn kết quả theo l tăng dần.\n\n**Input:** n rồi n dòng l r. **Output:** số đoạn k, tiếp theo k dòng l r.\n\n**Giới hạn:** 0 ≤ n ≤ 10000; −10⁶ ≤ l ≤ r ≤ 10⁶.', 'Sắp xếp theo đầu trái, rồi mở rộng đoạn cuối khi l ≤ r cuối. O(n log n), bộ nhớ O(n). Các ca chạm biên và đoạn lồng nhau bắt lỗi dùng < thay cho ≤.', ['sorting','intervals','stdin'], [('4\n1 3\n3 7\n10 12\n11 11\n','2\n1 7\n10 12\n'),('0\n','0\n'),('3\n-4 -2\n-3 4\n0 0\n','1\n-4 4\n'),('3\n5 5\n1 1\n3 3\n','3\n1 1\n3 3\n5 5\n')], {
'python':'import sys\na=list(map(int,sys.stdin.buffer.read().split()));p=sorted(zip(a[1::2],a[2::2]));out=[]\nfor l,r in p:\n    if out and l<=out[-1][1]:out[-1][1]=max(out[-1][1],r)\n    else:out.append([l,r])\nprint(len(out))\nfor row in out:print(*row)\n',
'javascript':"const a=require('fs').readFileSync(0,'utf8').trim().split(/\\s+/).map(Number),p=[];for(let i=0;i<a[0];i++)p.push([a[1+2*i],a[2+2*i]]);p.sort((x,y)=>x[0]-y[0]||x[1]-y[1]);let o=[];for(const [l,r] of p){if(o.length&&l<=o[o.length-1][1])o[o.length-1][1]=Math.max(r,o[o.length-1][1]);else o.push([l,r]);}console.log([String(o.length),...o.map(x=>x.join(' '))].join('\\n'));\n",
'cpp':'#include <bits/stdc++.h>\nusing namespace std;int main(){int n;cin>>n;vector<pair<int,int>>p(n),o;for(auto&x:p)cin>>x.first>>x.second;sort(p.begin(),p.end());for(auto x:p){if(!o.empty()&&x.first<=o.back().second)o.back().second=max(o.back().second,x.second);else o.push_back(x);}cout<<o.size()<<"\\n";for(auto x:o)cout<<x.first<<" "<<x.second<<"\\n";}\n',
'java':'import java.util.*;public class Main{public static void main(String[]args){Scanner in=new Scanner(System.in);int n=in.nextInt();int[][]p=new int[n][2];for(int[]x:p){x[0]=in.nextInt();x[1]=in.nextInt();}Arrays.sort(p,(x,y)->Integer.compare(x[0],y[0]));List<int[]>o=new ArrayList<>();for(int[]x:p){if(!o.isEmpty()&&x[0]<=o.get(o.size()-1)[1])o.get(o.size()-1)[1]=Math.max(o.get(o.size()-1)[1],x[1]);else o.add(x.clone());}System.out.println(o.size());for(int[]x:o)System.out.println(x[0]+" "+x[1]);}}\n'})

stdio('03-station-route','Đường đi trong mạng trạm','Có n trạm đánh số 0 đến n−1 và m cạnh hai chiều, mỗi cạnh đi mất một bước. Tìm số bước ít nhất từ s đến t; trả −1 nếu không tới được.\n\n**Input:** n m s t, rồi m dòng u v. **Output:** khoảng cách.\n\n**Giới hạn:** 1 ≤ n ≤ 10000; 0 ≤ m ≤ 30000. Cho phép cạnh trùng và khuyên.', 'BFS từ s, đánh dấu khoảng cách khi đưa vào hàng đợi. O(n+m). Có ca không liên thông, chu trình và s=t để loại DFS đếm sai hoặc bỏ trường hợp rỗng.', ['graph','bfs','queue'], [('5 4 0 4\n0 1\n1 4\n0 2\n2 3\n','2\n'),('3 1 0 2\n0 1\n','-1\n'),('1 1 0 0\n0 0\n','0\n'),('4 5 0 3\n0 1\n1 2\n2 0\n2 3\n0 1\n','2\n')], {
'python':'import sys\nfrom collections import deque\na=list(map(int,sys.stdin.buffer.read().split()));n,m,s,t=a[:4];g=[[]for _ in range(n)]\nfor i in range(m):u,v=a[4+2*i:6+2*i];g[u].append(v);g[v].append(u)\nd=[-1]*n;d[s]=0;q=deque([s])\nwhile q:\n u=q.popleft()\n for v in g[u]:\n  if d[v]<0:d[v]=d[u]+1;q.append(v)\nprint(d[t])\n',
'javascript':"const a=require('fs').readFileSync(0,'utf8').trim().split(/\\s+/).map(Number),[n,m,s,t]=a,g=Array.from({length:n},()=>[]);for(let i=0;i<m;i++){let u=a[4+2*i],v=a[5+2*i];g[u].push(v);g[v].push(u);}let d=Array(n).fill(-1),q=[s];d[s]=0;for(let i=0;i<q.length;i++)for(const v of g[q[i]])if(d[v]<0){d[v]=d[q[i]]+1;q.push(v);}console.log(d[t]);\n",
'cpp':'#include <bits/stdc++.h>\nusing namespace std;int main(){int n,m,s,t;cin>>n>>m>>s>>t;vector<vector<int>>g(n);for(int i=0,u,v;i<m;i++){cin>>u>>v;g[u].push_back(v);g[v].push_back(u);}vector<int>d(n,-1);queue<int>q;q.push(s);d[s]=0;while(!q.empty()){int u=q.front();q.pop();for(int v:g[u])if(d[v]<0){d[v]=d[u]+1;q.push(v);}}cout<<d[t]<<"\\n";}\n',
'java':'import java.util.*;public class Main{public static void main(String[]args){Scanner in=new Scanner(System.in);int n=in.nextInt(),m=in.nextInt(),s=in.nextInt(),t=in.nextInt();List<List<Integer>>g=new ArrayList<>();for(int i=0;i<n;i++)g.add(new ArrayList<>());for(int i=0;i<m;i++){int u=in.nextInt(),v=in.nextInt();g.get(u).add(v);g.get(v).add(u);}int[]d=new int[n];Arrays.fill(d,-1);ArrayDeque<Integer>q=new ArrayDeque<>();q.add(s);d[s]=0;while(!q.isEmpty()){int u=q.remove();for(int v:g.get(u))if(d[v]<0){d[v]=d[u]+1;q.add(v);}}System.out.println(d[t]);}}\n'})

stdio('04-budget-selection','Chọn lô hàng theo ngân sách','Mỗi lô i có chi phí cᵢ và giá trị vᵢ. Mỗi lô chọn tối đa một lần; tổng chi phí không quá B. Tìm tổng giá trị lớn nhất.\n\n**Input:** n B, rồi n dòng cᵢ vᵢ. **Output:** giá trị lớn nhất.\n\n**Giới hạn:** 0 ≤ n ≤ 100; 0 ≤ B ≤ 5000; 1 ≤ cᵢ ≤ 5000; 0 ≤ vᵢ ≤ 10000.', 'Quy hoạch động 0/1 theo ngân sách, duyệt ngân sách giảm dần cho mỗi lô. O(nB), bộ nhớ O(B). Ca một lô với ngân sách dư bắt lỗi vô tình tái sử dụng lô.', ['dynamic-programming','knapsack'], [('3 5\n2 3\n3 4\n4 10\n','10\n'),('1 4\n2 3\n','3\n'),('2 0\n1 7\n2 9\n','0\n'),('0 10\n','0\n')], {
'python':'import sys\na=list(map(int,sys.stdin.buffer.read().split()));n,b=a[:2];d=[0]*(b+1)\nfor i in range(n):\n c,v=a[2+2*i:4+2*i]\n for j in range(b,c-1,-1):d[j]=max(d[j],d[j-c]+v)\nprint(d[b])\n',
'javascript':"const a=require('fs').readFileSync(0,'utf8').trim().split(/\\s+/).map(Number),[n,b]=a,d=Array(b+1).fill(0);for(let i=0;i<n;i++){let c=a[2+2*i],v=a[3+2*i];for(let j=b;j>=c;j--)d[j]=Math.max(d[j],d[j-c]+v);}console.log(d[b]);\n",
'cpp':'#include <bits/stdc++.h>\nusing namespace std;int main(){int n,b;cin>>n>>b;vector<int>d(b+1);while(n--){int c,v;cin>>c>>v;for(int j=b;j>=c;j--)d[j]=max(d[j],d[j-c]+v);}cout<<d[b]<<"\\n";}\n',
'java':'import java.util.*;public class Main{public static void main(String[]args){Scanner in=new Scanner(System.in);int n=in.nextInt(),b=in.nextInt();int[]d=new int[b+1];while(n-->0){int c=in.nextInt(),v=in.nextInt();for(int j=b;j>=c;j--)d[j]=Math.max(d[j],d[j-c]+v);}System.out.println(d[b]);}}\n'})

function('05-pair-indices','Cặp giá trị đạt mục tiêu','pairIndices',[P('values',A('int32')),P('target','int32')],A('int32'),'Trả về hai chỉ số khác nhau i,j sao cho values[i]+values[j]=target. Chấp nhận mọi cặp hợp lệ và cả hai thứ tự.\n\n**Giới hạn:** 2 ≤ n ≤ 1000; |values[i]|, |target| ≤ 10⁶; đảm bảo có lời giải.','Lưu chỉ số của giá trị đã gặp trong hash map, kiểm tra phần bù trước khi thêm phần tử hiện tại. O(n). Checker kiểm tính chất thay vì ép một cặp chuẩn.', ['hash-map','array'], [([[2,7,11,15],9],[0,1]),([[3,3],6],[0,1]),([[2,3,2,3],5],[0,1]),([[-4,0,9,4],0],[0,3])], {
'python':'seen={}\nfor i,v in enumerate(values):\n    if target-v in seen:return [seen[target-v],i]\n    seen[v]=i\nreturn []',
'javascript':'const seen=new Map();for(let i=0;i<values.length;i++){if(seen.has(target-values[i]))return [seen.get(target-values[i]),i];seen.set(values[i],i);}return [];',
'cpp':'map<int,int> seen;for(int i=0;i<(int)values.size();i++){auto it=seen.find(target-values[i]);if(it!=seen.end())return {it->second,i};seen[values[i]]=i;}return {};',
'java':'Map<Integer,Integer> seen=new HashMap<>();for(int i=0;i<values.size();i++){Integer j=seen.get(target-values.get(i));if(j!=null)return Arrays.asList(j,i);seen.put(values.get(i),i);}return new ArrayList<>();'},comparison={'kind':'property','checkerId':'pair-indices-v1'})

function('06-unique-segment','Đoạn mã không lặp dài nhất','longestUnique',[P('text','string')],'int32','Trả về độ dài đoạn con liên tiếp dài nhất không lặp ký tự. Chuỗi chỉ gồm ký tự ASCII in được; phân biệt hoa thường và dấu cách.\n\n**Giới hạn:** 0 ≤ độ dài ≤ 10000.','Duy trì cửa sổ trượt và vị trí xuất hiện cuối của mỗi ký tự. Khi lặp, tăng đầu trái nhưng không cho lùi. O(n), bộ nhớ O(128).', ['string','sliding-window'], [(['abcaef'],5),([''],0),(['abba'],2),(['A aA'],3)], {
'python':'last={};left=0;best=0\nfor i,c in enumerate(text):\n    left=max(left,last.get(c,-1)+1);last[c]=i;best=max(best,i-left+1)\nreturn best',
'javascript':'let last=new Map(),left=0,best=0;for(let i=0;i<text.length;i++){left=Math.max(left,(last.get(text[i])??-1)+1);last.set(text[i],i);best=Math.max(best,i-left+1);}return best;',
'cpp':'vector<int>last(128,-1);int left=0,best=0;for(int i=0;i<(int)text.size();i++){left=max(left,last[(unsigned char)text[i]]+1);last[(unsigned char)text[i]]=i;best=max(best,i-left+1);}return best;',
'java':'Map<Character,Integer>last=new HashMap<>();int left=0,best=0;for(int i=0;i<text.length();i++){char c=text.charAt(i);left=Math.max(left,last.getOrDefault(c,-1)+1);last.put(c,i);best=Math.max(best,i-left+1);}return best;'})

function('07-merge-sorted','Gộp hai dãy đã sắp','mergeSorted',[P('left',A('int32')),P('right',A('int32'))],A('int32'),'Gộp hai dãy không giảm thành một dãy không giảm, giữ đầy đủ số lần xuất hiện của mỗi giá trị. Không cần sửa hai dãy đầu vào.\n\n**Giới hạn:** tổng độ dài ≤ 20000; giá trị thuộc int32.','Hai con trỏ chọn phần tử nhỏ hơn ở đầu mỗi dãy; thêm phần còn lại. O(n+m). Ca một dãy rỗng và số trùng phát hiện mất phần tử.', ['two-pointers','array'], [([[1,3,3],[2,3,4]],[1,2,3,3,3,4]),([[],[]],[]),([[],[-2,0]],[-2,0]),([[-5,-1],[2]],[-5,-1,2])], {
'python':'out=[];i=j=0\nwhile i<len(left) and j<len(right):\n    if left[i]<=right[j]:out.append(left[i]);i+=1\n    else:out.append(right[j]);j+=1\nreturn out+left[i:]+right[j:]',
'javascript':'let o=[],i=0,j=0;while(i<left.length&&j<right.length)o.push(left[i]<=right[j]?left[i++]:right[j++]);return o.concat(left.slice(i),right.slice(j));',
'cpp':'vector<int>o;size_t i=0,j=0;while(i<left.size()&&j<right.size())o.push_back(left[i]<=right[j]?left[i++]:right[j++]);while(i<left.size())o.push_back(left[i++]);while(j<right.size())o.push_back(right[j++]);return o;',
'java':'List<Integer>o=new ArrayList<>();int i=0,j=0;while(i<left.size()&&j<right.size())o.add(left.get(i)<=right.get(j)?left.get(i++):right.get(j++));while(i<left.size())o.add(left.get(i++));while(j<right.size())o.add(right.get(j++));return o;'},difficulty='easy')

function('08-first-threshold','Tìm ngưỡng đầu tiên','firstAtLeast',[P('values',A('int64')),P('target','int64')],'int32','Trong dãy int64 không giảm, tìm chỉ số nhỏ nhất có giá trị ≥ target. Nếu không có, trả −1.\n\n**Giới hạn:** 0 ≤ n ≤ 10000; toàn bộ miền int64. JavaScript phải giữ BigInt, không chuyển sang Number.','Tìm kiếm nhị phân trên khoảng nửa mở [l,r). Dùng so sánh trực tiếp, không trừ hai int64 vì có thể tràn. O(log n).', ['binary-search','int64'], [([[I64(1),I64(3),I64(3),I64(7)],I64(3)],1),([[],I64(0)],-1),([[I64(9007199254740992),I64(9007199254740993)],I64(9007199254740993)],1),([[I64(-9223372036854775808),I64(9223372036854775807)],I64(9223372036854775807)],1),([[I64(4)],I64(5)],-1)], {
'python':'lo,hi=0,len(values)\nwhile lo<hi:\n    mid=(lo+hi)//2\n    if values[mid]<target:lo=mid+1\n    else:hi=mid\nreturn lo if lo<len(values) else -1',
'javascript':'let lo=0,hi=values.length;while(lo<hi){const m=Math.floor((lo+hi)/2);if(values[m]<target)lo=m+1;else hi=m;}return lo<values.length?lo:-1;',
'cpp':'auto it=lower_bound(values.begin(),values.end(),target);return it==values.end()?-1:(int)(it-values.begin());',
'java':'int lo=0,hi=values.size();while(lo<hi){int m=(lo+hi)/2;if(values.get(m)<target)lo=m+1;else hi=m;}return lo<values.size()?lo:-1;'})

function('09-code-groups','Nhóm mã cùng thành phần','groupCodes',[P('codes',A('string'))],A(A('string')),'Hai mã cùng nhóm nếu có cùng số lượng từng ký tự. Mã chỉ gồm a–z, có thể rỗng. Sắp xếp từng nhóm từ điển; sau đó sắp các nhóm theo mã đầu tiên. Giữ mã trùng.\n\n**Giới hạn:** ≤ 2000 mã; mỗi mã ≤ 50 ký tự.','Dùng chuỗi ký tự đã sắp làm khóa hash. Sắp từng nhóm rồi sắp kết quả. Tổng thời gian O(Σ |s| log |s| + n log n).', ['hash-map','sorting','string'], [([['ab','ba','c','abc','cab']],[['ab','ba'],['abc','cab'],['c']]),([[]],[]),([['','a','','a']],[['',''],['a','a']]),([['bb','b']],[['b'],['bb']])], {
'python':'groups={}\nfor code in codes:groups.setdefault("".join(sorted(code)),[]).append(code)\nreturn sorted(sorted(g) for g in groups.values())',
'javascript':'const g=new Map();for(const s of codes){const k=[...s].sort().join(\'\');if(!g.has(k))g.set(k,[]);g.get(k).push(s);}return [...g.values()].map(a=>a.sort()).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);',
'cpp':'map<string,vector<string>>g;for(auto s:codes){auto k=s;sort(k.begin(),k.end());g[k].push_back(s);}vector<vector<string>>out;for(auto&entry:g){sort(entry.second.begin(),entry.second.end());out.push_back(entry.second);}sort(out.begin(),out.end());return out;',
'java':'Map<String,List<String>>g=new HashMap<>();for(String s:codes){char[]a=s.toCharArray();Arrays.sort(a);g.computeIfAbsent(new String(a),k->new ArrayList<>()).add(s);}List<List<String>>out=new ArrayList<>(g.values());for(List<String>a:out)Collections.sort(a);out.sort((a,b)->a.get(0).compareTo(b.get(0)));return out;'})

function('10-map-regions','Đếm và đánh dấu vùng bản đồ','countRegions',[P('grid',A(A('int32')))],'int32','Lưới chữ nhật gồm 0 và 1. Hai ô đất 1 nối nhau theo bốn hướng. Trả số vùng đất, đồng thời đổi mọi ô đất đã thăm thành 0 ngay trong grid. Hệ thống chấm cả giá trị trả về và grid sau lời gọi.\n\n**Giới hạn:** số hàng và cột ≤ 100; lưới rỗng hợp lệ.','Duyệt lưới; mỗi ô 1 chưa thăm mở một DFS/BFS và tăng bộ đếm. Dùng stack để tránh tràn ngăn xếp. O(h×w), bộ nhớ O(h×w).', ['graph','grid','mutation'], [([[[1,1,0],[0,0,1],[1,0,1]]],{'value':3,'arguments':[[[0,0,0],[0,0,0],[0,0,0]]]}),([[]],{'value':0,'arguments':[[]]}),([[[0,0],[0,0]]],{'value':0,'arguments':[[[0,0],[0,0]]]}),([[[1,0],[0,1]]],{'value':2,'arguments':[[[0,0],[0,0]]]})], {
'python':'h=len(grid);w=len(grid[0]) if h else 0;count=0\nfor r in range(h):\n    for c in range(w):\n        if grid[r][c]!=1:continue\n        count+=1;grid[r][c]=0;stack=[(r,c)]\n        while stack:\n            x,y=stack.pop()\n            for a,b in ((x-1,y),(x+1,y),(x,y-1),(x,y+1)):\n                if 0<=a<h and 0<=b<w and grid[a][b]==1:grid[a][b]=0;stack.append((a,b))\nreturn count',
'javascript':'let h=grid.length,w=h?grid[0].length:0,count=0;for(let r=0;r<h;r++)for(let c=0;c<w;c++){if(grid[r][c]!==1)continue;count++;grid[r][c]=0;let st=[[r,c]];while(st.length){const[x,y]=st.pop();for(const[a,b]of[[x-1,y],[x+1,y],[x,y-1],[x,y+1]])if(a>=0&&a<h&&b>=0&&b<w&&grid[a][b]===1){grid[a][b]=0;st.push([a,b]);}}}return count;',
'cpp':'int h=grid.size(),w=h?grid[0].size():0,count=0;for(int r=0;r<h;r++)for(int c=0;c<w;c++){if(grid[r][c]!=1)continue;count++;grid[r][c]=0;vector<pair<int,int>>st{{r,c}};while(!st.empty()){auto[x,y]=st.back();st.pop_back();for(auto[a,b]:vector<pair<int,int>>{{x-1,y},{x+1,y},{x,y-1},{x,y+1}})if(a>=0&&a<h&&b>=0&&b<w&&grid[a][b]==1){grid[a][b]=0;st.push_back({a,b});}}}return count;',
'java':'int h=grid.size(),w=h==0?0:grid.get(0).size(),count=0;for(int r=0;r<h;r++)for(int c=0;c<w;c++){if(grid.get(r).get(c)!=1)continue;count++;grid.get(r).set(c,0);ArrayDeque<int[]>st=new ArrayDeque<>();st.push(new int[]{r,c});while(!st.isEmpty()){int[]p=st.pop();for(int[]a:new int[][]{{p[0]-1,p[1]},{p[0]+1,p[1]},{p[0],p[1]-1},{p[0],p[1]+1}})if(a[0]>=0&&a[0]<h&&a[1]>=0&&a[1]<w&&grid.get(a[0]).get(a[1])==1){grid.get(a[0]).set(a[1],0);st.push(a);}}}return count;'},mutation={'kind':'both','arguments':[0]})

function('11-grid-cost','Chi phí đường trên lưới','minimumCost',[P('grid',A(A('int32')))],'int64','Từ góc trên trái đến góc dưới phải, mỗi bước chỉ đi sang phải hoặc xuống. Chi phí là tổng giá trị các ô đã đi qua, gồm hai đầu. Trả chi phí nhỏ nhất. Lưới rỗng trả 0.\n\n**Giới hạn:** hình chữ nhật h,w ≤ 100; mỗi ô 0…10⁶.','DP theo một hàng: d[c] là chi phí tốt nhất đến ô hiện tại; lấy min từ trên và trái. O(h×w), bộ nhớ O(w).', ['dynamic-programming','grid','int64'], [([[[1,3,1],[1,5,1],[4,2,1]]],I64(7)),([[]],I64(0)),([[[0,0,0]]],I64(0)),([[[1000000],[1000000]]],I64(2000000))], {
'python':'if not grid or not grid[0]:return 0\nw=len(grid[0]);d=[10**30]*w;d[0]=0\nfor row in grid:\n    for c,v in enumerate(row):d[c]=min(d[c],d[c-1] if c else 10**30)+v\nreturn d[-1]',
'javascript':'if(!grid.length||!grid[0].length)return 0n;const w=grid[0].length,d=Array(w).fill(10n**30n);d[0]=0n;for(const row of grid)for(let c=0;c<w;c++){const left=c?d[c-1]:10n**30n;d[c]=(d[c]<left?d[c]:left)+BigInt(row[c]);}return d[w-1];',
'cpp':'if(grid.empty()||grid[0].empty())return 0LL;int w=grid[0].size();vector<long long>d(w,1LL<<60);d[0]=0;for(auto&row:grid)for(int c=0;c<w;c++)d[c]=min(d[c],c?d[c-1]:(1LL<<60))+row[c];return d.back();',
'java':'if(grid.isEmpty()||grid.get(0).isEmpty())return 0L;int w=grid.get(0).size();long[]d=new long[w];Arrays.fill(d,Long.MAX_VALUE/4);d[0]=0;for(List<Integer>row:grid)for(int c=0;c<w;c++)d[c]=Math.min(d[c],c>0?d[c-1]:Long.MAX_VALUE/4)+row.get(c);return d[w-1];'})

function('12-bracket-tasks','Kiểm tra ngoặc nhiệm vụ','validBrackets',[P('text','string')],'boolean','Chuỗi chỉ gồm (), [] và {}. Trả true nếu mọi dấu mở được đóng đúng loại, đúng thứ tự; chuỗi rỗng hợp lệ.\n\n**Giới hạn:** độ dài ≤ 20000.','Dùng stack lưu dấu đóng đang chờ. Gặp dấu đóng phải khớp đỉnh stack. O(n), bộ nhớ O(n).', ['stack','string'], [(['([]{})'],True),([''],True),(['([)]'],False),(['(()'],False),([']'],False)], {
'python':'stack=[];pairs={"(":")","[":"]","{":"}"}\nfor c in text:\n    if c in pairs:stack.append(pairs[c])\n    elif not stack or stack.pop()!=c:return False\nreturn not stack',
'javascript':"let s=[],p={'(':')','[':']','{':'}'};for(const c of text){if(p[c])s.push(p[c]);else if(!s.length||s.pop()!==c)return false;}return s.length===0;",
'cpp':'vector<char>st;for(char c:text){if(c==\'(\')st.push_back(\')\');else if(c==\'[\')st.push_back(\']\');else if(c==\'{\')st.push_back(\'}\');else{if(st.empty()||st.back()!=c)return false;st.pop_back();}}return st.empty();',
'java':'ArrayDeque<Character>s=new ArrayDeque<>();for(char c:text.toCharArray()){if(c==\'(\')s.push(\')\');else if(c==\'[\')s.push(\']\');else if(c==\'{\')s.push(\'}\');else if(s.isEmpty()||s.pop()!=c)return false;}return s.isEmpty();'},difficulty='easy')

function('13-reverse-list','Đảo danh sách liên kết','reverseList',[P('head',L('int32'))],L('int32'),'Đảo chiều danh sách liên kết đơn và trả về đầu mới. Node có val và next. Danh sách đầu vào không có chu trình. Trên wire, [] biểu diễn danh sách rỗng.\n\n**Giới hạn:** ≤ 10000 node; giá trị int32.','Lưu next trước khi đổi liên kết, rồi dịch prev và current. O(n), bộ nhớ phụ O(1). Checker giới hạn số node và phát hiện chu trình đầu ra.', ['linked-list','pointers'], [([[1,2,3]],[3,2,1]),([[]],[]),([[7]],[7]),([[2,2,-1]],[-1,2,2])], {
'python':'prev=None\nwhile head is not None:\n    nxt=head.next;head.next=prev;prev=head;head=nxt\nreturn prev',
'javascript':'let prev=null;while(head!==null){let next=head.next;head.next=prev;prev=head;head=next;}return prev;',
'cpp':'ListNode<int>*prev=nullptr;while(head){auto*next=head->next;head->next=prev;prev=head;head=next;}return prev;',
'java':'ListNode<Integer>prev=null;while(head!=null){ListNode<Integer>next=head.next;head.next=prev;prev=head;head=next;}return prev;'})

function('14-merge-task-lists','Ghép danh sách công việc','mergeLists',[P('left',L('int32')),P('right',L('int32'))],L('int32'),'Hai danh sách đơn đã sắp không giảm. Ghép thành danh sách không giảm và giữ số trùng; có thể tái sử dụng node đầu vào. Hai danh sách không chia sẻ node.\n\n**Giới hạn:** tổng node ≤ 10000; giá trị int32.','Dùng node giả và con trỏ tail, luôn chọn node có giá trị nhỏ hơn. O(n+m), bộ nhớ phụ O(1).', ['linked-list','two-pointers'], [([[1,3],[2,3]],[1,2,3,3]),([[],[]],[]),([[],[1]],[1]),([[-3,-3],[-4,0]],[-4,-3,-3,0])], {
'python':'dummy=ListNode(0);tail=dummy\nwhile left is not None and right is not None:\n    if left.val<=right.val:tail.next=left;left=left.next\n    else:tail.next=right;right=right.next\n    tail=tail.next\ntail.next=left if left is not None else right\nreturn dummy.next',
'javascript':'let dummy=new ListNode(0),tail=dummy;while(left!==null&&right!==null){if(left.val<=right.val){tail.next=left;left=left.next;}else{tail.next=right;right=right.next;}tail=tail.next;}tail.next=left!==null?left:right;return dummy.next;',
'cpp':'ListNode<int>dummy;auto*tail=&dummy;while(left&&right){if(left->val<=right->val){tail->next=left;left=left->next;}else{tail->next=right;right=right->next;}tail=tail->next;}tail->next=left?left:right;return dummy.next;',
'java':'ListNode<Integer>dummy=new ListNode<>(0),tail=dummy;while(left!=null&&right!=null){if(left.val<=right.val){tail.next=left;left=left.next;}else{tail.next=right;right=right.next;}tail=tail.next;}tail.next=left!=null?left:right;return dummy.next;'})

function('15-route-tree-depth','Chiều sâu cây tuyến','treeDepth',[P('root',T('int32'))],'int32','Trả số node trên đường dài nhất từ gốc xuống lá. Cây rỗng có chiều sâu 0. Wire format là level-order với null cho con thiếu; bỏ null cuối không đổi cây.\n\n**Giới hạn:** ≤ 10000 node; cây không có chu trình.','BFS theo tầng và đếm số tầng. Tránh phụ thuộc độ sâu đệ quy. O(n), bộ nhớ O(bề rộng cây).', ['tree','bfs'], [([[1,2,3,None,4]],3),([[]],0),([[5]],1),([[1,None,2,None,3]],3)], {
'python':'if root is None:return 0\nqueue=[root];depth=0\nwhile queue:\n    depth+=1;queue=[child for node in queue for child in (node.left,node.right) if child is not None]\nreturn depth',
'javascript':'if(root===null)return 0;let q=[root],depth=0;while(q.length){depth++;let next=[];for(const n of q){if(n.left)next.push(n.left);if(n.right)next.push(n.right);}q=next;}return depth;',
'cpp':'if(!root)return 0;deque<TreeNode<int>*>q{root};int depth=0;while(!q.empty()){int n=q.size();depth++;while(n--){auto*x=q.front();q.pop_front();if(x->left)q.push_back(x->left);if(x->right)q.push_back(x->right);}}return depth;',
'java':'if(root==null)return 0;ArrayDeque<TreeNode<Integer>>q=new ArrayDeque<>();q.add(root);int depth=0;while(!q.isEmpty()){int n=q.size();depth++;while(n-->0){TreeNode<Integer>x=q.remove();if(x.left!=null)q.add(x.left);if(x.right!=null)q.add(x.right);}}return depth;'})

function('16-level-order','Duyệt cây theo tầng','levelOrder',[P('root',T('int32'))],A(A('int32')),'Trả các giá trị của cây theo từng tầng, từ trên xuống; trong mỗi tầng từ trái sang phải. Cây rỗng trả [].\n\n**Giới hạn:** ≤ 10000 node, giá trị int32.','Hàng đợi BFS với số phần tử đầu mỗi tầng cố định. O(n), bộ nhớ O(n) tính cả kết quả.', ['tree','queue','nested-array'], [([[1,2,3,None,4]],[[1],[2,3],[4]]),([[]],[]),([[1,None,2,None,3]],[[1],[2],[3]]),([[2,2,2]],[[2],[2,2]])], {
'python':'out=[];queue=[root] if root is not None else []\nwhile queue:\n    out.append([node.val for node in queue]);queue=[child for node in queue for child in (node.left,node.right) if child is not None]\nreturn out',
'javascript':'let out=[],q=root?[root]:[];while(q.length){out.push(q.map(n=>n.val));let next=[];for(const n of q){if(n.left)next.push(n.left);if(n.right)next.push(n.right);}q=next;}return out;',
'cpp':'vector<vector<int>>out;if(!root)return out;deque<TreeNode<int>*>q{root};while(!q.empty()){int n=q.size();vector<int>row;while(n--){auto*x=q.front();q.pop_front();row.push_back(x->val);if(x->left)q.push_back(x->left);if(x->right)q.push_back(x->right);}out.push_back(row);}return out;',
'java':'List<List<Integer>>out=new ArrayList<>();if(root==null)return out;ArrayDeque<TreeNode<Integer>>q=new ArrayDeque<>();q.add(root);while(!q.isEmpty()){int n=q.size();List<Integer>row=new ArrayList<>();while(n-->0){TreeNode<Integer>x=q.remove();row.add(x.val);if(x.left!=null)q.add(x.left);if(x.right!=null)q.add(x.right);}out.add(row);}return out;'})

def seq(names,args):return {'operations':names,'arguments':args}
def class_problem(slug,title,name,ctor,methods,statement,editorial,tags,cases,refs,mutants,difficulty='medium'):
    spec={'version':1,'mode':'class_sequence','className':name,'constructorParameters':ctor,'methods':[{'name':n,'parameters':p,'returns':r} for n,p,r in methods],'comparison':{'kind':'exact'}}
    py='class '+name+':\n    def __init__(self'+''.join(', '+p['name'] for p in ctor)+'):\n        pass\n'
    js='class '+name+' {\n constructor('+','.join(p['name'] for p in ctor)+') {}\n'
    cpp='using namespace std;\nclass '+name+' {public:\n'+name+'('+','.join(cpp_type(p['type'])+' '+p['name'] for p in ctor)+') {}\n'
    java='import java.util.*;\nclass '+name+' {\npublic '+name+'('+','.join(java_type(p['type'])+' '+p['name'] for p in ctor)+') {}\n'
    for method,params,result in methods:
        py+='    def '+method+'(self'+''.join(', '+p['name'] for p in params)+'):\n        raise NotImplementedError("Implement method")\n'
        js+=' '+method+'('+','.join(p['name'] for p in params)+'){throw new Error("Implement method");}\n'
        cpp+=cpp_type(result)+' '+method+'('+','.join(cpp_type(p['type'])+' '+p['name'] for p in params)+'){throw logic_error("Implement method");}\n'
        java+='public '+java_type(result)+' '+method+'('+','.join(java_type(p['type'])+' '+p['name'] for p in params)+'){throw new UnsupportedOperationException("Implement method");}\n'
    starters={'python':py,'javascript':js+'}\nmodule.exports={'+name+'};\n','cpp':cpp+'};\n','java':java+'}\n'}
    save(slug,title,spec,statement,editorial,tags,cases,refs,starters,mutants,difficulty)

nullable={'kind':'nullable','value':'int32'}
lru_refs={
'python':'from collections import OrderedDict\nclass BoundedCache:\n    def __init__(self,capacity):self.capacity=capacity;self.data=OrderedDict()\n    def get(self,key):\n        if key not in self.data:return None\n        self.data.move_to_end(key);return self.data[key]\n    def put(self,key,value):\n        if self.capacity==0:return\n        self.data[key]=value;self.data.move_to_end(key)\n        if len(self.data)>self.capacity:self.data.popitem(last=False)\n',
'javascript':'class BoundedCache{constructor(capacity){this.capacity=capacity;this.data=new Map();}get(key){if(!this.data.has(key))return null;const v=this.data.get(key);this.data.delete(key);this.data.set(key,v);return v;}put(key,value){if(this.capacity===0)return;this.data.delete(key);this.data.set(key,value);if(this.data.size>this.capacity)this.data.delete(this.data.keys().next().value);}}module.exports={BoundedCache};\n',
'cpp':'using namespace std;class BoundedCache{int capacity;map<int,int>data;vector<int>order;void touch(int k){order.erase(remove(order.begin(),order.end(),k),order.end());order.push_back(k);}public:BoundedCache(int cap):capacity(cap){}optional<int>get(int key){auto it=data.find(key);if(it==data.end())return nullopt;touch(key);return it->second;}void put(int key,int value){if(capacity==0)return;data[key]=value;touch(key);if((int)data.size()>capacity){data.erase(order.front());order.erase(order.begin());}}};\n',
'java':'import java.util.*;class BoundedCache{int capacity;LinkedHashMap<Integer,Integer>data=new LinkedHashMap<>(16,0.75f,true);public BoundedCache(int capacity){this.capacity=capacity;}public Integer get(int key){return data.get(key);}public void put(int key,int value){if(capacity==0)return;data.put(key,value);if(data.size()>capacity)data.remove(data.keySet().iterator().next());}}\n'}
lru_mutants={
'python':'class BoundedCache:\n    def __init__(self,capacity):self.data={}\n    def get(self,key):return self.data.get(key)\n    def put(self,key,value):self.data[key]=value\n',
'javascript':'class BoundedCache{constructor(capacity){this.data=new Map();}get(k){return this.data.has(k)?this.data.get(k):null;}put(k,v){this.data.set(k,v);}}module.exports={BoundedCache};\n',
'cpp':'using namespace std;class BoundedCache{map<int,int>d;public:BoundedCache(int capacity){}optional<int>get(int k){if(!d.count(k))return nullopt;return d[k];}void put(int k,int v){d[k]=v;}};\n',
'java':'import java.util.*;class BoundedCache{Map<Integer,Integer>d=new HashMap<>();public BoundedCache(int capacity){}public Integer get(int k){return d.get(k);}public void put(int k,int v){d.put(k,v);}}\n'}
class_problem('17-bounded-cache','Bộ nhớ đệm dung lượng giới hạn','BoundedCache',[P('capacity','int32')],[('put',[P('key','int32'),P('value','int32')],'void'),('get',[P('key','int32')],nullable)],'Cài bộ nhớ đệm LRU với capacity mục. put cập nhật giá trị và đánh dấu vừa dùng; get trả giá trị và đánh dấu vừa dùng, hoặc null khi thiếu. Khi vượt capacity, loại khóa lâu nhất chưa dùng. capacity=0 không giữ dữ liệu.\n\n**Giới hạn:** 0 ≤ capacity ≤ 1000; ≤ 2000 thao tác; key/value int32.','Dùng hash map cùng danh sách thứ tự truy cập. Reference C++ dùng vector để mã minh họa ngắn và phù hợp giới hạn; Python/Java/JS dùng cấu trúc giữ thứ tự. Mutant không loại khóa bị bắt bởi eviction và capacity=0.', ['class','cache','hash-map'], [(seq(['BoundedCache','put','put','get','put','get','get'],[[2],[1,10],[2,20],[1],[3,30],[2],[3]]),[None,None,None,10,None,None,30]),(seq(['BoundedCache','put','get'],[[0],[1,2],[1]]),[None,None,None]),(seq(['BoundedCache','put','put','get','put','get'],[[1],[5,2],[5,7],[5],[6,9],[5]]),[None,None,None,7,None,None])],lru_refs,lru_mutants)

queue_refs={
'python':'from collections import deque\nclass MinQueue:\n    def __init__(self):self.q=deque();self.m=deque()\n    def push(self,value):\n        self.q.append(value)\n        while self.m and self.m[-1]>value:self.m.pop()\n        self.m.append(value)\n    def pop(self):\n        if not self.q:return None\n        v=self.q.popleft()\n        if self.m[0]==v:self.m.popleft()\n        return v\n    def minimum(self):return self.m[0] if self.m else None\n',
'javascript':'class MinQueue{constructor(){this.q=[];}push(v){this.q.push(v);}pop(){return this.q.length?this.q.shift():null;}minimum(){return this.q.length?Math.min(...this.q):null;}}module.exports={MinQueue};\n',
'cpp':'using namespace std;class MinQueue{deque<int>q,m;public:MinQueue(){}void push(int v){q.push_back(v);while(!m.empty()&&m.back()>v)m.pop_back();m.push_back(v);}optional<int>pop(){if(q.empty())return nullopt;int v=q.front();q.pop_front();if(m.front()==v)m.pop_front();return v;}optional<int>minimum(){if(m.empty())return nullopt;return m.front();}};\n',
'java':'import java.util.*;class MinQueue{ArrayDeque<Integer>q=new ArrayDeque<>(),m=new ArrayDeque<>();public MinQueue(){}public void push(int v){q.add(v);while(!m.isEmpty()&&m.peekLast()>v)m.removeLast();m.add(v);}public Integer pop(){if(q.isEmpty())return null;int v=q.remove();if(m.peek()==v)m.remove();return v;}public Integer minimum(){return m.peek();}}\n'}
queue_mutants={
'python':'class MinQueue:\n    def __init__(self):self.q=[]\n    def push(self,value):self.q.append(value)\n    def pop(self):return self.q.pop(0) if self.q else None\n    def minimum(self):return self.q[0] if self.q else None\n',
'javascript':'class MinQueue{constructor(){this.q=[];}push(v){this.q.push(v);}pop(){return this.q.length?this.q.shift():null;}minimum(){return this.q.length?this.q[0]:null;}}module.exports={MinQueue};\n',
'cpp':'using namespace std;class MinQueue{deque<int>q;public:MinQueue(){}void push(int v){q.push_back(v);}optional<int>pop(){if(q.empty())return nullopt;int v=q.front();q.pop_front();return v;}optional<int>minimum(){if(q.empty())return nullopt;return q.front();}};\n',
'java':'import java.util.*;class MinQueue{ArrayDeque<Integer>q=new ArrayDeque<>();public MinQueue(){}public void push(int v){q.add(v);}public Integer pop(){return q.poll();}public Integer minimum(){return q.peek();}}\n'}
class_problem('18-minimum-queue','Hàng đợi có truy vấn nhỏ nhất','MinQueue',[],[('push',[P('value','int32')],'void'),('pop',[],nullable),('minimum',[],nullable)],'Hỗ trợ push(value), pop() lấy phần tử đầu và minimum() xem giá trị nhỏ nhất mà không xóa. Khi rỗng, pop và minimum trả null. Giữ các giá trị trùng.\n\n**Giới hạn:** ≤ 2000 thao tác; value int32.','Dùng queue thường và deque đơn điệu. Khi thêm, chỉ loại giá trị lớn hơn, giữ bản sao của giá trị bằng nhau. Mỗi phần tử vào/ra tối đa một lần. Mutant trả phần tử đầu thay vì minimum bị loại.', ['class','queue','monotonic-queue'], [(seq(['MinQueue','push','push','minimum','pop','minimum'],[[],[5],[2],[],[],[]]),[None,None,None,2,5,2]),(seq(['MinQueue','minimum','pop'],[[],[],[]]),[None,None,None]),(seq(['MinQueue','push','push','push','pop','minimum','pop','minimum'],[[],[1],[1],[3],[],[],[],[]]),[None,None,None,None,1,1,1,3])],queue_refs,queue_mutants)

counter_refs={
'python':'from collections import deque\nclass WindowCounter:\n    def __init__(self,width):self.width=width;self.events=deque()\n    def hit(self,time):self.events.append(time)\n    def count(self,time):\n        while self.events and self.events[0]<=time-self.width:self.events.popleft()\n        return len(self.events)\n',
'javascript':'class WindowCounter{constructor(width){this.width=width;this.events=[];}hit(time){this.events.push(time);}count(time){while(this.events.length&&this.events[0]<=time-this.width)this.events.shift();return this.events.length;}}module.exports={WindowCounter};\n',
'cpp':'using namespace std;class WindowCounter{int width;deque<int>events;public:WindowCounter(int w):width(w){}void hit(int time){events.push_back(time);}int count(int time){while(!events.empty()&&events.front()<=time-width)events.pop_front();return events.size();}};\n',
'java':'import java.util.*;class WindowCounter{int width;ArrayDeque<Integer>events=new ArrayDeque<>();public WindowCounter(int w){width=w;}public void hit(int time){events.add(time);}public int count(int time){while(!events.isEmpty()&&events.peek()<=time-width)events.remove();return events.size();}}\n'}
counter_mutants={r:s.replace('<=time-self.width','<time-self.width').replace('<=time-this.width','<time-this.width').replace('<=time-width','<time-width') for r,s in counter_refs.items()}
class_problem('19-window-counter','Bộ đếm theo cửa sổ thời gian','WindowCounter',[P('width','int32')],[('hit',[P('time','int32')],'void'),('count',[P('time','int32')],'int32')],'hit(time) ghi một sự kiện; count(time) trả số sự kiện có timestamp trong khoảng (time−width,time]. Nhiều sự kiện cùng timestamp đều được đếm. Timestamp của toàn bộ thao tác không giảm.\n\n**Giới hạn:** 1 ≤ width ≤ 10000; 0 ≤ time ≤ 10⁶; ≤ 2000 thao tác.','Lưu timestamp trong deque, loại đầu có timestamp ≤ time−width khi đếm. O(q) khấu hao. Mutant dùng dấu < bị bắt tại biên trái mở.', ['class','queue','time-window'], [(seq(['WindowCounter','hit','hit','count','count'],[[3],[1],[2],[3],[4]]),[None,None,None,2,1]),(seq(['WindowCounter','hit','hit','count','count'],[[1],[5],[5],[5],[6]]),[None,None,None,2,0]),(seq(['WindowCounter','count'],[[10],[0]]),[None,0])],counter_refs,counter_mutants)

trie_refs={
'python':'class PrefixDirectory:\n    def __init__(self):self.words=set()\n    def insert(self,word):self.words.add(word)\n    def search(self,word):return word in self.words\n    def startsWith(self,prefix):return any(w.startswith(prefix) for w in self.words)\n',
'javascript':'class PrefixDirectory{constructor(){this.words=new Set();}insert(word){this.words.add(word);}search(word){return this.words.has(word);}startsWith(prefix){return [...this.words].some(w=>w.startsWith(prefix));}}module.exports={PrefixDirectory};\n',
'cpp':'using namespace std;class PrefixDirectory{set<string>words;public:PrefixDirectory(){}void insert(string word){words.insert(word);}bool search(string word){return words.count(word)>0;}bool startsWith(string prefix){auto it=words.lower_bound(prefix);return it!=words.end()&&it->compare(0,prefix.size(),prefix)==0;}};\n',
'java':'import java.util.*;class PrefixDirectory{Set<String>words=new HashSet<>();public PrefixDirectory(){}public void insert(String word){words.add(word);}public boolean search(String word){return words.contains(word);}public boolean startsWith(String prefix){for(String w:words)if(w.startsWith(prefix))return true;return false;}}\n'}
trie_mutants={
'python':trie_refs['python'].replace('return any(w.startswith(prefix) for w in self.words)','return prefix in self.words'),
'javascript':trie_refs['javascript'].replace('return [...this.words].some(w=>w.startsWith(prefix));','return this.words.has(prefix);'),
'cpp':trie_refs['cpp'].replace('auto it=words.lower_bound(prefix);return it!=words.end()&&it->compare(0,prefix.size(),prefix)==0;','return words.count(prefix)>0;'),
'java':trie_refs['java'].replace('for(String w:words)if(w.startsWith(prefix))return true;return false;','return words.contains(prefix);')}
class_problem('20-prefix-directory','Danh bạ tiền tố','PrefixDirectory',[],[('insert',[P('word','string')],'void'),('search',[P('word','string')],'boolean'),('startsWith',[P('prefix','string')],'boolean')],'insert(word) thêm từ, thêm trùng không tạo bản sao. search(word) kiểm tra từ chính xác. startsWith(prefix) kiểm tra có ít nhất một từ bắt đầu bằng prefix. Chuỗi rỗng được phép: prefix rỗng trả true khi danh bạ có ít nhất một từ. Chỉ dùng a–z.\n\n**Giới hạn:** ≤ 2000 thao tác; mỗi chuỗi dài ≤ 100.','Có thể dùng trie cho thời gian theo độ dài chuỗi. Reference dùng tập hợp để minh họa rõ semantics trong giới hạn nhỏ; C++ dùng lower_bound. Mutant nhầm tìm tiền tố với tìm từ đầy đủ bị loại.', ['class','string','prefix','hash-map'], [(seq(['PrefixDirectory','insert','search','startsWith','insert','search'],[[],['route'],['rou'],['rou'],['rou'],['rou']]),[None,None,False,True,None,True]),(seq(['PrefixDirectory','startsWith','insert','search','startsWith'],[[],[''],[''],[''],['']]),[None,False,None,True,True]),(seq(['PrefixDirectory','insert','insert','search','startsWith'],[[],['ab'],['ab'],['ab'],['z']]),[None,None,None,True,False])],trie_refs,trie_mutants)

from advanced_pack import register_advanced_problems

register_advanced_problems(A=A, T=T, I64=I64, P=P, function=function, stdio=stdio, class_problem=class_problem)

(ROOT/'catalog.json').write_text(json.dumps({'contractVersion':1,'count':len(CATALOG),'problems':CATALOG},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(f'Generated {len(CATALOG)} original draft algorithm packages')
