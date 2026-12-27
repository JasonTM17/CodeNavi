"""Regenerate original synthetic SQL exercises; no external statements/data copied.

Expected tables are computed independently in Python for review. Native reference
and mutant execution is still required before any revision may be published.
"""
from __future__ import annotations
from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
import json
from pathlib import Path

ROOT=Path(__file__).resolve().parents[4] / 'content' / 'problems' / 'sql'
D=Decimal
PROBLEMS=[]


def existing_problem_ids():
    catalog_path=ROOT/'catalog.json'
    if not catalog_path.exists():
        return {}
    catalog=json.loads(catalog_path.read_text(encoding='utf-8'))
    return {item['id']:item['problemId'] for item in catalog.get('problems',[]) if 'id' in item and 'problemId' in item}


PROBLEM_IDS=existing_problem_ids()


def next_problem_id():
    used=list(PROBLEM_IDS.values())
    for catalog_path in (ROOT.parent).glob('*/catalog.json'):
        try:
            entries=json.loads(catalog_path.read_text(encoding='utf-8')).get('problems',[])
        except (OSError,ValueError):
            continue
        used.extend(item['problemId'] for item in entries if 'problemId' in item)
    return max(used,default=0)+1


def problem_id(identifier):
    if identifier not in PROBLEM_IDS:
        PROBLEM_IDS[identifier]=next_problem_id()
    return PROBLEM_IDS[identifier]


def literal(value):
    if value is None: return 'NULL'
    if isinstance(value,(int,Decimal)): return str(value)
    return "'"+str(value).replace("'","''")+"'"


def cell(value,kind):
    if value is None:return {"type":"null"}
    if kind in {'integer','decimal','float'}:value=str(value)
    return {"type":kind,"value":value}


def problem(number,slug,title,description,schemas,datasets,columns,reference,mutant,evaluate,*,tags=(),mode='bag',tie_keys=(),difficulty=None):
    assert len(datasets)>=4
    cols=[{'name':name,'type':kind,'nullable':True} for name,kind in columns]
    if isinstance(reference,str):reference={d:reference for d in ('postgresql','mysql')}
    if isinstance(mutant,str):mutant={d:mutant for d in ('postgresql','mysql')}
    tests=[]
    for n,data in enumerate(datasets):
        inputs={};expected={}
        values=evaluate(data)
        for dialect in ('postgresql','mysql'):
            schema=[f"CREATE TABLE {table} ("+', '.join(f'{name} {type_}' for name,type_ in fields)+')' for table,fields in schemas.items()]
            seed=[]
            for table,fields in schemas.items():
                rows=data.get(table,[])
                if rows:
                    seed.append(f"INSERT INTO {table} ("+', '.join(f[0] for f in fields)+') VALUES '+', '.join('('+', '.join(literal(v) for v in row)+')' for row in rows))
            inputs[dialect]={'schema':schema,'seed':seed}
            expected[dialect]={'columns':cols,'rows':[[cell(v,kind) for v,(_,kind) in zip(row,columns)] for row in values]}
        tests.append({'id':('sample' if n==0 else f'edge-{n}'),'hidden':n>0,'input':inputs,'expected':expected})
    comparison={'mode':mode}
    if tie_keys:comparison['tieKeys']=list(tie_keys)
    specs={d:{'dialect':d,'tables':list(schemas),'columns':cols,'comparison':comparison,'limits':{'max_bytes':4194304}} for d in ('postgresql','mysql')}
    manifest={
        'contractVersion':1,'title':title,'statement':{'vi':description+'\n\nDữ liệu mẫu là dữ liệu tổng hợp. Giữ chính xác NULL, số thập phân và số dòng trùng. '+('Thứ tự kết quả không quan trọng.' if mode=='bag' else 'Tuân theo thứ tự được nêu trong đề.')},
        'constraints':'Một truy vấn chỉ đọc; tối đa 65.536 byte mã SQL, 10.000 dòng kết quả và 4 MiB output. Giá trị integer có thể vượt 2^53; giữ độ chính xác decimal. Tuân theo kiểu và tên cột đã mô tả.','mode':'sql_query','runtimes':['postgresql','mysql'],'tags':list(tags),'difficulty':difficulty or ('easy' if number<=5 else 'medium'),
        'provenance':{'author':'CodeNavi project','license':'AGPL-3.0-only','origin':'Original CodeNavi synthetic exercise written for this repository; no third-party problem text or dataset.'},
        'limits':{'cpuMs':2000,'wallMs':5000,'memoryMb':512,'pids':128,'outputBytes':4194304,'compileMs':10000,'maxSourceBytes':65536},
        'samples':[{'input':tests[0]['input'],'expected':tests[0]['expected'],'explanation':'Bảng kết quả được giữ theo đúng kiểu từng cột. Tập mẫu này công khai.'}],
        'testcases':tests,'starterCode':{d:'-- Viết một truy vấn SELECT chỉ đọc.\nSELECT 1;' for d in ('postgresql','mysql')},
        'referenceSolutions':reference,'mutantSolutions':{d:[mutant[d]] for d in ('postgresql','mysql')},
        'sql':{'publicSchema':'\n'.join(tests[0]['input']['postgresql']['schema']),'dialects':specs},
    }
    folder=ROOT/f'{number:02d}-{slug}';folder.mkdir(exist_ok=True)
    (folder/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    (folder/'README.md').write_text(f'# {title}\n\n{description}\n\n## Kiểm định\n\nBốn bộ dữ liệu tự viết gồm một mẫu công khai và ba bộ biên. Tệp manifest chứa cả PostgreSQL và MySQL, lời giải tham chiếu và lời giải sai để phân biệt. Các bộ gắn `hidden` chỉ mô phỏng chính sách phản hồi; toàn bộ dữ liệu demo này đã công khai trong Git.\n\nTrạng thái: **draft — native engine validation required**. Kết quả mong đợi được tính độc lập bằng Python; chưa phải bằng chứng chạy oracle PostgreSQL/MySQL. Chỉ xuất bản sau khi tất cả reference được AC và mutant bị từ chối trên engine thật.\n\nNguồn gốc: nội dung và dữ liệu tổng hợp viết riêng cho CodeNavi. License: AGPL-3.0-only theo repository.\n',encoding='utf-8')
    PROBLEMS.append({'problemId':problem_id(folder.name),'id':folder.name,'title':title,'manifest':folder.name+'/manifest.json','status':'draft','nativeValidation':'not-run'})

orders={'orders':[('id','BIGINT'),('customer_id','BIGINT'),('store_id','BIGINT'),('status','VARCHAR(24)'),('amount','DECIMAL(20,2)'),('ordered_on','DATE')]}
O1=[(1,1,1,'paid',D('10.25'),'2026-01-01'),(2,2,1,'pending',D('20.00'),'2026-01-02'),(3,1,2,'paid',D('0.00'),'2026-02-01')]
O2=[(4,3,2,None,None,'2026-12-31'),(5,3,1,'paid',D('123.45'),'2026-01-31'),(6,4,1,'refunded',D('123.45'),'2026-02-01'),(7,4,2,'paid',None,'2026-02-28'),(8,5,2,'paid',D('0.01'),'2026-03-01')]
O3=[(9007199254740993,1,1,'paid',D('999999999999999.99'),'2026-12-31'),(9007199254740994,1,1,'paid',D('0.01'),'2027-01-01'),(9007199254740995,2,2,'PAID',D('100'),'2027-01-01')]
OD=[{'orders':x} for x in (O1,O2,[],O3)]
problem(1,'paid-orders','Đơn hàng đã thanh toán','Từ orders, trả id và amount của mọi đơn có status đúng bằng paid. Không loại đơn có amount bằng 0 hoặc NULL; trạng thái được so đúng chữ thường.',orders,OD,[('id','integer'),('amount','decimal')],"SELECT id, amount FROM orders WHERE status = 'paid'","SELECT id, amount FROM orders WHERE status = 'paid' AND amount > 0",lambda d:[(r[0],r[4]) for r in d['orders'] if r[3]=='paid'],tags=['filter','null','boundary'])

products={'products':[('id','BIGINT'),('name','VARCHAR(100)'),('category','VARCHAR(32)')]}
PD=[{'products':[(1,'Bút','school'),(2,'Vở','school'),(3,'Bút','office')]},{'products':[(4,'Bút','school'),(5,'Bút','school'),(6,None,'office'),(7,' bút ','office')]},{'products':[]},{'products':[(8,'A','x'),(9,'a','x'),(10,'A','x'),(11,'','x')]}]
problem(2,'product-projection','Danh sách tên sản phẩm','Trả một cột name cho từng bản ghi của products. Hai sản phẩm trùng tên vẫn phải xuất hiện hai lần. Không chuẩn hóa khoảng trắng hoặc chữ hoa.',products,PD,[('name','text')],'SELECT name FROM products','SELECT DISTINCT name FROM products',lambda d:[(r[1],) for r in d['products']],tags=['projection','duplicates'])

def revenue(d):
    grouped=defaultdict(list)
    for r in d['orders']:
        if r[3]=='paid':grouped[r[2]].append(r[4])
    return [(k,sum((x for x in v if x is not None),D(0))) for k,v in grouped.items()]
problem(3,'store-revenue','Doanh thu đã thu theo cửa hàng','Nhóm các đơn paid theo store_id. Trả store_id và revenue là tổng amount, coi amount NULL là 0. Chỉ xuất cửa hàng có ít nhất một đơn paid. Giữ chính xác hai chữ số thập phân.',orders,OD,[('store_id','integer'),('revenue','decimal')],"SELECT store_id, CAST(SUM(COALESCE(amount, 0)) AS DECIMAL(20,2)) AS revenue FROM orders WHERE status = 'paid' GROUP BY store_id","SELECT store_id, CAST(SUM(COALESCE(amount, 0)) AS DECIMAL(20,2)) AS revenue FROM orders GROUP BY store_id",revenue,tags=['aggregate','decimal','null'])

customer_schema={'customers':[('id','BIGINT'),('name','VARCHAR(100)')],**orders}
CD=[{'customers':[(1,'An'),(2,'Bình'),(3,'Chi')],'orders':O1},{'customers':[(3,'Chi'),(4,'Dung'),(9,'Hà')],'orders':O2},{'customers':[(1,'An')],'orders':[]},{'customers':[],'orders':O3}]
problem(4,'customers-no-orders','Khách hàng chưa có đơn','Trả id và name của khách hàng trong customers không có bất kỳ bản ghi orders nào có customer_id tương ứng. Đơn pending, refunded hay NULL vẫn tính là một đơn.',customer_schema,CD,[('id','integer'),('name','text')],"SELECT c.id, c.name FROM customers c WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id)","SELECT c.id, c.name FROM customers c WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id AND o.status = 'paid')",lambda d:[r for r in d['customers'] if all(o[1]!=r[0] for o in d['orders'])],tags=['anti-join','not-exists'])
problem(5,'count-present-values','Đếm đơn và số tiền đã biết','Với từng store_id xuất hiện trong orders, trả store_id, order_count là số đơn và known_amount_count là số amount khác NULL. Amount bằng 0 là một giá trị đã biết.',orders,OD,[('store_id','integer'),('order_count','integer'),('known_amount_count','integer')],'SELECT store_id, COUNT(*) AS order_count, COUNT(amount) AS known_amount_count FROM orders GROUP BY store_id','SELECT store_id, COUNT(*) AS order_count, COUNT(*) AS known_amount_count FROM orders GROUP BY store_id',lambda d:[(s,len(rs),sum(r[4] is not None for r in rs)) for s,rs in ((s,[r for r in d['orders'] if r[2]==s]) for s in {r[2] for r in d['orders']})],tags=['count','null'])

def monthly(d):
    sums=defaultdict(lambda:D(0))
    for r in d['orders']:
        if r[3]=='paid':sums[r[5][:7]]+=r[4] or D(0)
    return [(D(k[:4]),D(k[5:7]),v) for k,v in sums.items()]
problem(6,'monthly-revenue','Doanh thu theo năm và tháng','Các ngày ordered_on là ngày lịch, không có múi giờ. Trả year_number, month_number và revenue từ đơn paid, nhóm theo cả năm và tháng. NULL amount tính 0. Hai cột năm và tháng có kiểu decimal, revenue có hai số lẻ.',orders,OD,[('year_number','decimal'),('month_number','decimal'),('revenue','decimal')],"SELECT CAST(EXTRACT(YEAR FROM ordered_on) AS DECIMAL(10,0)) AS year_number, CAST(EXTRACT(MONTH FROM ordered_on) AS DECIMAL(10,0)) AS month_number, CAST(SUM(COALESCE(amount,0)) AS DECIMAL(20,2)) AS revenue FROM orders WHERE status='paid' GROUP BY CAST(EXTRACT(YEAR FROM ordered_on) AS DECIMAL(10,0)), CAST(EXTRACT(MONTH FROM ordered_on) AS DECIMAL(10,0))","SELECT CAST(EXTRACT(YEAR FROM ordered_on) AS DECIMAL(10,0)) AS year_number, CAST(EXTRACT(MONTH FROM ordered_on) AS DECIMAL(10,0)) AS month_number, CAST(SUM(COALESCE(amount,0)) AS DECIMAL(20,2)) AS revenue FROM orders GROUP BY CAST(EXTRACT(YEAR FROM ordered_on) AS DECIMAL(10,0)), CAST(EXTRACT(MONTH FROM ordered_on) AS DECIMAL(10,0))",monthly,tags=['dates','aggregate'])
AVG_DATA=OD[:3]+[{'orders':[(1,1,1,'paid',D('10'),'2026-01-01'),(2,1,1,'paid',D('10'),'2026-01-02'),(3,1,1,'paid',None,'2026-01-03')]}]
problem(7,'above-average-orders','Đơn có giá trị cao hơn trung bình','Trả id, amount của đơn có amount lớn hơn trung bình amount của mọi đơn có số tiền đã biết. So sánh nghiêm ngặt lớn hơn; nếu không có số tiền đã biết thì kết quả rỗng.',orders,AVG_DATA,[('id','integer'),('amount','decimal')],'SELECT id, amount FROM orders WHERE amount > (SELECT AVG(amount) FROM orders)','SELECT id, amount FROM orders WHERE amount >= (SELECT AVG(amount) FROM orders)',lambda d:[(r[0],r[4]) for r in d['orders'] if r[4] is not None and r[4] > (sum((x[4] for x in d['orders'] if x[4] is not None),D(0))/max(1,sum(x[4] is not None for x in d['orders'])))],tags=['subquery','average'])

sales_schema={'sales':[('id','BIGINT'),('product_id','BIGINT'),('region','VARCHAR(32)')]}
SD=[{'sales':[(1,1,'north'),(2,1,'south'),(3,2,'north')]},{'sales':[(1,1,'north'),(2,1,'north'),(3,2,None),(4,2,'east'),(5,3,'west'),(6,3,'east')]},{'sales':[]},{'sales':[(1,9,'x'),(2,9,'x'),(3,9,'x'),(4,10,'x'),(5,10,'y')]}]
problem(8,'multiple-regions','Sản phẩm được bán ở nhiều khu vực','Trả product_id và region_count cho sản phẩm có ít nhất hai region khác NULL khác nhau. Nhiều giao dịch cùng khu vực chỉ tính khu vực đó một lần.',sales_schema,SD,[('product_id','integer'),('region_count','integer')],'SELECT product_id, COUNT(DISTINCT region) AS region_count FROM sales GROUP BY product_id HAVING COUNT(DISTINCT region) >= 2','SELECT product_id, COUNT(region) AS region_count FROM sales GROUP BY product_id HAVING COUNT(region) >= 2',lambda d:[(p,len(regions)) for p,regions in ((p,{r[2] for r in d['sales'] if r[1]==p and r[2] is not None}) for p in {r[1] for r in d['sales']}) if len(regions)>=2],tags=['distinct','group-by'])

staff_schema={'staff_sales':[('employee','VARCHAR(40)'),('amount','DECIMAL(20,2)')]}
ST=[{'staff_sales':[('An',D('30')),('Bình',D('20')),('Chi',D('20')),('Dung',D('10'))]},{'staff_sales':[('An',D('5')),('An',D('5')),('Bình',D('10')),('Chi',D('1'))]},{'staff_sales':[]},{'staff_sales':[('x',D('0')),('y',D('0')),('z',D('-1'))]}]
def ranks(d,top=False):
    sums=defaultdict(lambda:D(0))
    for employee,amount in d['staff_sales']:sums[employee]+=amount
    levels=sorted(set(sums.values()),reverse=True)
    return [(employee,total,1+levels.index(total)) for employee,total in sums.items() if not top or levels.index(total)<2]
rank_query='WITH totals AS (SELECT employee, CAST(SUM(amount) AS DECIMAL(20,2)) AS total FROM staff_sales GROUP BY employee) SELECT employee, total, DENSE_RANK() OVER (ORDER BY total DESC) AS sales_rank FROM totals'
problem(9,'dense-sales-rank','Xếp hạng doanh số liên tục','Cộng amount theo employee rồi trả employee, total, sales_rank. Doanh số cao hơn có hạng nhỏ hơn, đồng doanh số đồng hạng, hạng tiếp theo không có khoảng trống. Không yêu cầu thứ tự hiển thị.',staff_schema,ST,[('employee','text'),('total','decimal'),('sales_rank','integer')],rank_query,rank_query.replace('DENSE_RANK()','RANK()'),ranks,tags=['window','dense-rank','ties'])

transactions={'transactions':[('id','BIGINT'),('account_id','BIGINT'),('amount','DECIMAL(20,2)'),('occurred_on','DATE')]}
TD=[{'transactions':[(1,1,D('10'),'2026-01-01'),(2,1,D('20'),'2026-01-02'),(3,2,D('5'),'2026-01-01')]},{'transactions':[(10,1,D('1'),'2026-02-01'),(11,1,D('2'),'2026-02-01'),(12,2,D('3'),'2026-02-02'),(13,2,D('4'),'2026-02-01')]},{'transactions':[]},{'transactions':[(9007199254740993,9,D('-1'),'2026-12-31'),(9007199254740994,9,D('0.01'),'2026-12-31')]}]
latest='WITH ranked AS (SELECT id, account_id, amount, ROW_NUMBER() OVER (PARTITION BY account_id ORDER BY occurred_on DESC, id DESC) AS position FROM transactions) SELECT account_id, id, amount FROM ranked WHERE position = 1'
problem(10,'latest-transaction','Giao dịch mới nhất của tài khoản','Trả account_id, id, amount cho mỗi tài khoản có giao dịch. Chọn occurred_on mới nhất; nếu cùng ngày chọn id lớn nhất. ID có thể lớn hơn 2^53.',transactions,TD,[('account_id','integer'),('id','integer'),('amount','decimal')],latest,latest.replace('id DESC','id ASC'),lambda d:[(a,r[0],r[2]) for a,r in ((a,max((r for r in d['transactions'] if r[1]==a),key=lambda r:(r[3],r[0]))) for a in {r[1] for r in d['transactions']})],tags=['row-number','tie-breaker','bigint'])

def cumulative(d):
    result=[];sums=defaultdict(lambda:D(0))
    for row in sorted(d['transactions'],key=lambda r:(r[1],r[3],r[0])):
        sums[row[1]]+=row[2];result.append((row[1],row[0],sums[row[1]]))
    return result
cum='SELECT account_id, id, CAST(SUM(amount) OVER (PARTITION BY account_id ORDER BY occurred_on, id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS DECIMAL(20,2)) AS running_total FROM transactions'
problem(11,'running-balance','Tổng giao dịch cộng dồn','Với từng giao dịch, trả account_id, id và running_total. Cộng theo tài khoản từ đầu đến giao dịch hiện tại, thứ tự ngày tăng rồi id tăng. Giao dịch cùng ngày vẫn được tính lần lượt theo id.',transactions,TD,[('account_id','integer'),('id','integer'),('running_total','decimal')],cum,'SELECT account_id, id, CAST(SUM(amount) OVER (PARTITION BY account_id ORDER BY occurred_on) AS DECIMAL(20,2)) AS running_total FROM transactions',cumulative,tags=['window','rows-frame'])

month_schema={'monthly_sales':[('month_number','BIGINT'),('amount','DECIMAL(20,2)')]}
MD=[{'monthly_sales':[(1,D('10')),(2,D('12')),(3,D('9'))]},{'monthly_sales':[(1,D('0')),(3,D('7')),(4,D('7'))]},{'monthly_sales':[]},{'monthly_sales':[(9,D('100.01')),(11,D('100.02')),(12,D('0'))]}]
previous='SELECT month_number, amount, CASE WHEN month_number - LAG(month_number) OVER (ORDER BY month_number) = 1 THEN LAG(amount) OVER (ORDER BY month_number) ELSE NULL END AS previous_amount FROM monthly_sales'
problem(12,'previous-calendar-month','So với tháng liền trước','Mỗi month_number là duy nhất trong một năm. Trả month_number, amount, previous_amount của đúng tháng liền trước. Nếu tháng đó không có bản ghi, previous_amount phải là NULL, không lấy tháng có dữ liệu gần nhất.',month_schema,MD,[('month_number','integer'),('amount','decimal'),('previous_amount','decimal')],previous,'SELECT month_number, amount, LAG(amount) OVER (ORDER BY month_number) AS previous_amount FROM monthly_sales',lambda d:[(m,a,dict(d['monthly_sales']).get(m-1)) for m,a in d['monthly_sales']],tags=['lag','missing-month'])

top='WITH totals AS (SELECT employee, CAST(SUM(amount) AS DECIMAL(20,2)) AS total FROM staff_sales GROUP BY employee), ranked AS (SELECT employee, total, DENSE_RANK() OVER (ORDER BY total DESC) AS sales_rank FROM totals) SELECT employee, total, sales_rank FROM ranked WHERE sales_rank <= 2'
problem(13,'top-two-tiers','Hai nhóm doanh số cao nhất','Trả employee, total và sales_rank cho nhân viên thuộc hai mức tổng doanh số cao nhất. Giữ tất cả nhân viên đồng mức ở biên, dùng hạng liên tục bắt đầu bằng 1.',staff_schema,ST,[('employee','text'),('total','decimal'),('sales_rank','integer')],top,top.replace('DENSE_RANK()','ROW_NUMBER()'),lambda d:ranks(d,True),tags=['top-n','ties'])

category_schema={'customers':[('id','BIGINT')],'required_categories':[('category','VARCHAR(32)')],'purchases':[('customer_id','BIGINT'),('category','VARCHAR(32)')]}
CAT=[{'customers':[(1,),(2,),(3,)],'required_categories':[('a',),('b',)],'purchases':[(1,'a'),(1,'b'),(2,'a')]},{'customers':[(1,),(2,)],'required_categories':[('a',),('b',)],'purchases':[(1,'a'),(1,'a'),(2,'a'),(2,'b'),(2,'b')]},{'customers':[(1,),(2,)],'required_categories':[],'purchases':[]},{'customers':[(5,),(6,)],'required_categories':[('a',),('b',),('c',)],'purchases':[(5,'a'),(5,'b'),(5,'c'),(6,'a'),(6,None)]}]
allcats='SELECT c.id FROM customers c WHERE NOT EXISTS (SELECT 1 FROM required_categories r WHERE NOT EXISTS (SELECT 1 FROM purchases p WHERE p.customer_id=c.id AND p.category=r.category))'
problem(14,'all-required-categories','Mua đủ nhóm hàng yêu cầu','Trả id của khách hàng đã mua ít nhất một lần ở mọi category trong required_categories. Mua lặp không bù cho nhóm còn thiếu. Nếu danh sách yêu cầu rỗng, mọi khách hàng đều đạt.',category_schema,CAT,[('id','integer')],allcats,'SELECT c.id FROM customers c WHERE (SELECT COUNT(*) FROM purchases p WHERE p.customer_id=c.id) = (SELECT COUNT(*) FROM required_categories)',lambda d:[(c[0],) for c in d['customers'] if {x[0] for x in d['required_categories']}<={p[1] for p in d['purchases'] if p[0]==c[0]}],tags=['division','not-exists','empty'])

items_schema={'items':[('order_id','BIGINT'),('product_id','BIGINT')]}
ITEM=[{'items':[(1,1),(1,2),(1,3),(2,1),(2,2)]},{'items':[(1,1),(1,1),(1,2),(1,2),(2,2),(2,3)]},{'items':[]},{'items':[(1,4),(2,4),(2,5),(3,5),(3,4),(4,6)]}]
def pairs(d):
    c=Counter();groups=defaultdict(set)
    for o,p in d['items']:groups[o].add(p)
    for products in groups.values():
        values=sorted(products)
        for i,a in enumerate(values):
            for b in values[i+1:]:c[a,b]+=1
    return [(a,b,count) for (a,b),count in c.items()]
pair_query='WITH unique_items AS (SELECT DISTINCT order_id, product_id FROM items) SELECT a.product_id AS first_product, b.product_id AS second_product, COUNT(*) AS order_count FROM unique_items a JOIN unique_items b ON a.order_id=b.order_id AND a.product_id<b.product_id GROUP BY a.product_id,b.product_id'
problem(15,'product-pairs','Cặp mặt hàng cùng đơn','Trả first_product, second_product, order_count cho mỗi cặp sản phẩm xuất hiện cùng đơn. first_product luôn nhỏ hơn second_product. Mỗi đơn chỉ đóng góp một lần cho một cặp dù items có dòng lặp.',items_schema,ITEM,[('first_product','integer'),('second_product','integer'),('order_count','integer')],pair_query,pair_query.replace('SELECT DISTINCT order_id, product_id','SELECT order_id, product_id'),pairs,tags=['self-join','duplicates'])

activity={'accounts':[('id','BIGINT')],'events':[('account_id','BIGINT'),('observed_on','DATE')]}
ACT=[{'accounts':[(1,),(2,),(3,)],'events':[(1,'2026-06-20'),(2,'2026-05-31')]},{'accounts':[(1,),(2,),(3,),(4,)],'events':[(1,'2026-05-30'),(1,'2026-06-01'),(2,'2026-05-31'),(3,'2026-05-30')]},{'accounts':[],'events':[]},{'accounts':[(9,),(10,)],'events':[(9,'2025-12-31'),(10,'2026-06-30')]}]
activity_pg="SELECT a.id, MAX(e.observed_on) AS last_seen FROM accounts a LEFT JOIN events e ON e.account_id=a.id GROUP BY a.id HAVING MAX(e.observed_on) IS NULL OR DATE '2026-06-30' - MAX(e.observed_on) >= 30"
activity_my="SELECT a.id, MAX(e.observed_on) AS last_seen FROM accounts a LEFT JOIN events e ON e.account_id=a.id GROUP BY a.id HAVING MAX(e.observed_on) IS NULL OR DATEDIFF('2026-06-30', MAX(e.observed_on)) >= 30"
def inactive(d):
    result=[]
    for (a,) in d['accounts']:
        last=max((e[1] for e in d['events'] if e[0]==a),default=None)
        if last is None or (date(2026,6,30)-date.fromisoformat(last)).days>=30:result.append((a,last))
    return result
problem(16,'inactive-accounts','Tài khoản chưa hoạt động trong ba mươi ngày','Tại mốc cố định 30 tháng 6 năm 2026, trả id và last_seen của tài khoản chưa từng có event hoặc lần cuối cách mốc ít nhất 30 ngày. Biên đúng 30 ngày được chọn. Không dùng ngày hiện tại của máy chủ.',activity,ACT,[('id','integer'),('last_seen','date')],{'postgresql':activity_pg,'mysql':activity_my},{'postgresql':activity_pg.replace('>= 30','> 30'),'mysql':activity_my.replace('>= 30','> 30')},inactive,tags=['dates','outer-join','boundary'])

group_schema={'teams':[('id','BIGINT')],'tasks':[('id','BIGINT'),('team_id','BIGINT'),('status','VARCHAR(24)')]}
TEAM=[{'teams':[(1,),(2,),(3,)],'tasks':[(1,1,'done'),(2,1,'todo'),(3,2,'done')]},{'teams':[(1,),(2,)],'tasks':[(1,1,'done'),(2,1,'todo'),(3,1,None)]},{'teams':[],'tasks':[]},{'teams':[(1,),(2,)],'tasks':[(1,1,'done'),(2,1,'done'),(3,1,'todo'),(4,2,'todo')]}]
ratio="SELECT t.id, CAST(CASE WHEN COUNT(k.id)=0 THEN 0 ELSE SUM(CASE WHEN k.status='done' THEN 1 ELSE 0 END)*100.0/COUNT(k.id) END AS DECIMAL(10,2)) AS completion_percent FROM teams t LEFT JOIN tasks k ON k.team_id=t.id GROUP BY t.id"
def percentages(d):
    result=[]
    for (team,) in d['teams']:
        rows=[r for r in d['tasks'] if r[1]==team]
        val=(D(sum(r[2]=='done' for r in rows))*100/len(rows)).quantize(D('.01'),rounding=ROUND_HALF_UP) if rows else D('0.00')
        result.append((team,val))
    return result
problem(17,'completion-rate','Tỷ lệ hoàn tất theo nhóm','Trả id và completion_percent của mọi teams. Phần trăm bằng số task done chia toàn bộ task của nhóm nhân 100, làm tròn hai số thập phân. Task có status NULL vẫn ở mẫu số; nhóm không có task có tỷ lệ 0.00.',group_schema,TEAM,[('id','integer'),('completion_percent','decimal')],ratio,ratio.replace('COUNT(k.id)','COUNT(k.status)'),percentages,tags=['ratio','decimal','zero-denominator'])

codes={'redemptions':[('code','VARCHAR(64)')]}
CODE=[{'redemptions':[('A',),('A',),('B',)]},{'redemptions':[(None,),(None,),('x',),('X',),('x',)]},{'redemptions':[]},{'redemptions':[('',),('',),('Z ',),('Z',),('Z',)]}]
problem(18,'reused-codes','Mã đã được dùng nhiều lần','Trả code và usage_count cho mỗi code khác NULL xuất hiện ít nhất hai lần trong redemptions. Phân biệt hoa thường và khoảng trắng theo collation đã pin; không nhóm NULL như một mã.',codes,CODE,[('code','text'),('usage_count','integer')],'SELECT code, COUNT(*) AS usage_count FROM redemptions WHERE code IS NOT NULL GROUP BY code HAVING COUNT(*) >= 2','SELECT code, COUNT(*) AS usage_count FROM redemptions GROUP BY code HAVING COUNT(*) >= 2',lambda d:[(code,n) for code,n in Counter(r[0] for r in d['redemptions'] if r[0] is not None).items() if n>=2],tags=['having','null','collation'])

employees={'employees':[('id','BIGINT'),('manager_id','BIGINT'),('name','VARCHAR(64)')]}
EMP=[{'employees':[(1,None,'Root'),(2,1,'A'),(3,2,'B'),(4,3,'C'),(5,4,'D')]},{'employees':[(1,None,'Root'),(2,1,'A'),(3,1,'B'),(4,2,'C'),(5,4,'D'),(9,99,'Orphan')]},{'employees':[]},{'employees':[(1,3,'Root'),(2,1,'A'),(3,2,'B')]}]
recursive='WITH RECURSIVE chain AS (SELECT id, name, 0 AS depth FROM employees WHERE id=1 UNION ALL SELECT e.id, e.name, c.depth+1 FROM employees e JOIN chain c ON e.manager_id=c.id WHERE c.depth<3) SELECT id,name,depth FROM chain'
def hierarchy(d):
    result=[(r[0],r[2],0) for r in d['employees'] if r[0]==1]
    index=0
    while index<len(result):
        id_,_,depth=result[index];index+=1
        if depth<3:result.extend((r[0],r[2],depth+1) for r in d['employees'] if r[1]==id_)
    return result
problem(19,'bounded-hierarchy','Chuỗi cấp quản lý có giới hạn','Bắt đầu nhân viên id 1 ở depth 0, đi xuống các nhân viên có manager_id bằng id ở bước trước. Trả id, name, depth đến depth 3, giữ mỗi đường đi (UNION ALL). Chuỗi có thể có vòng; giới hạn depth phải dừng nó. Nhân viên không nối với id 1 không xuất hiện.',employees,EMP,[('id','integer'),('name','text'),('depth','integer')],recursive,recursive.replace('c.depth<3','c.depth<2'),hierarchy,tags=['recursive-cte','bounded-recursion'])

sources={'source_a':[('label','VARCHAR(64)'),('amount','DECIMAL(20,2)')],'source_b':[('label','VARCHAR(64)'),('amount','DECIMAL(20,2)')]}
SRC=[{'source_a':[('a',D('1')),('b',D('2'))],'source_b':[('a',D('1')),('c',D('3'))]},{'source_a':[(None,None),('x',D('0.01')),('x',D('0.01'))],'source_b':[(None,None),('x',D('0.01'))]},{'source_a':[],'source_b':[]},{'source_a':[('same',D('1.00'))],'source_b':[('same',D('1.00')),('same',D('1.00'))]}]
problem(20,'combine-sources','Gộp báo cáo từ hai nguồn','Trả label, amount của toàn bộ bản ghi source_a và source_b. Mỗi bản ghi đầu vào tạo một dòng kết quả; bản ghi trùng nhau giữa hoặc trong nguồn vẫn giữ đủ số lần xuất hiện.',sources,SRC,[('label','text'),('amount','decimal')],'SELECT label,amount FROM source_a UNION ALL SELECT label,amount FROM source_b','SELECT label,amount FROM source_a UNION SELECT label,amount FROM source_b',lambda d:d['source_a']+d['source_b'],tags=['union-all','duplicates','null'])

from advanced_pack import register_advanced_sql

ADVANCED_EDITORIALS = register_advanced_sql(problem=problem, D=D)

(ROOT/'catalog.json').write_text(json.dumps({'contractVersion':1,'count':len(PROBLEMS),'problems':PROBLEMS},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(f'Generated {len(PROBLEMS)} original SQL exercises; native validation remains required.')

EDITORIALS={
1:'Lọc trực tiếp status bằng phép so sánh chính xác với chuỗi paid. Không thêm điều kiện amount vì trạng thái thanh toán và việc biết số tiền là hai thuộc tính khác nhau. Amount 0 và NULL vẫn được giữ. Mutant thêm amount > 0 và làm mất các dòng hợp lệ.',
2:'Chiếu cột name của mỗi dòng. SQL SELECT thông thường giữ multiplicity; DISTINCT sẽ gộp các sản phẩm có cùng tên và sai yêu cầu. Khoảng trắng, chữ hoa và giá trị NULL là một phần của dữ liệu.',
3:'Lọc paid trước khi GROUP BY store_id, sau đó COALESCE từng amount thành 0 và cộng. CAST kết quả về decimal giữ hợp đồng cột. Mutant cộng cả đơn chưa thanh toán hoặc đã hoàn tiền, nên có thể tăng doanh thu sai.',
4:'Dùng NOT EXISTS tương quan theo customer_id: một khách hàng được chọn khi không có bất kỳ đơn tương ứng. Không lọc trạng thái trong truy vấn con. Mutant chỉ xét paid nên nhầm khách có đơn pending/refunded là chưa từng đặt hàng.',
5:'COUNT(*) đếm mọi dòng còn COUNT(amount) bỏ qua NULL. Giá trị 0 vẫn là một giá trị và được COUNT(amount) tính. Mutant dùng COUNT(*) cho cả hai cột không phân biệt được dữ liệu thiếu.',
6:'Nhóm theo cả năm và tháng lấy từ ngày lịch cố định trong fixture; lọc paid trước khi tổng hợp. Nếu chỉ nhóm tháng, tháng một của hai năm sẽ bị nhập chung. NULL amount được thay bằng 0, không dùng ngày hệ thống.',
7:'Truy vấn con AVG(amount) tự bỏ NULL; điều kiện ngoài dùng dấu > nghiêm ngặt. Khi tất cả amount NULL, AVG là NULL và không có dòng được chọn. Bộ biên có các amount cùng bằng trung bình để phân biệt mutant dùng >=.',
8:'Đếm COUNT(DISTINCT region) theo product_id rồi lọc bằng HAVING. DISTINCT giữ một lần cho mỗi khu vực và COUNT tự bỏ NULL. Mutant dùng COUNT(region) nhầm số giao dịch với số khu vực.',
9:'CTE totals tính doanh số từng nhân viên. DENSE_RANK theo total giảm tạo các mức 1, 2, 2, 3 khi có đồng hạng. RANK tạo khoảng trống 1, 2, 2, 4 và là mutant cần bị từ chối.',
10:'ROW_NUMBER phân vùng theo account_id và sắp ngày giảm, id giảm. Chọn position 1 tạo đúng một dòng mỗi tài khoản; id là tiêu chí phá hòa xác định. Mutant id tăng chọn giao dịch cũ hơn khi trùng ngày.',
11:'SUM cửa sổ phân vùng theo tài khoản, thứ tự ngày rồi id. Khung ROWS từ đầu đến dòng hiện tại cộng riêng từng giao dịch. Mutant bỏ id và dùng khung mặc định theo ngày có thể cộng cả các dòng đồng ngày cùng lúc.',
12:'LAG tìm bản ghi đứng trước, sau đó kiểm tra chênh lệch month_number có đúng 1 hay không. Chỉ khi liên tiếp mới lấy amount trước, còn thiếu tháng trả NULL. LAG đơn thuần không đủ để biểu diễn tháng lịch liền trước.',
13:'Tổng hợp doanh số rồi xếp DENSE_RANK. Chọn sales_rank <= 2 giữ tất cả nhân viên ở hai mức cao nhất, kể cả nhiều người ở mức thứ hai. ROW_NUMBER chỉ giữ hai cá nhân và làm mất các đáp án đồng hạng.',
14:'Hai lớp NOT EXISTS diễn đạt không có nhóm yêu cầu nào mà khách chưa mua. Nếu required_categories rỗng, mệnh đề đúng cho mọi khách hàng. Đếm số lượt mua không giải quyết được mua trùng hoặc nhóm ngoài danh sách.',
15:'Khử trùng cặp order_id/product_id trước khi self join. Điều kiện a.product_id < b.product_id tạo một hướng duy nhất và không ghép sản phẩm với chính nó. COUNT trên các đơn sau bước khử trùng cho đúng số đơn có cặp.',
16:'LEFT JOIN giữ tài khoản chưa có event, MAX lấy ngày cuối và HAVING kiểm tra NULL hoặc khoảng cách ít nhất 30 ngày so với mốc cố định. PostgreSQL trừ hai DATE; MySQL dùng DATEDIFF. Biên >= 30 khác > 30.',
17:'LEFT JOIN giữ cả nhóm không có task. COUNT(k.id) đếm task thật, bao gồm status NULL; SUM(CASE...) đếm done. Nhân 100.0 trước khi chia để tránh chia nguyên; CAST decimal làm tròn hai số lẻ và CASE xử lý mẫu số 0.',
18:'Bỏ NULL trước GROUP BY, rồi dùng HAVING COUNT(*) >= 2. Mã rỗng vẫn là chuỗi hợp lệ; case và khoảng trắng được giữ bởi collation đã chọn. Mutant không loại NULL sẽ tạo thêm một nhóm NULL không được yêu cầu.',
19:'CTE đệ quy có anchor id 1 và bước nối manager_id. Depth tăng đúng một ở mỗi bước; điều kiện depth < 3 trước khi sinh con giới hạn kết quả đến depth 3. UNION ALL giữ các đường đi; vòng trong dữ liệu vẫn kết thúc nhờ giới hạn.',
20:'UNION ALL nối hai luồng dòng mà không khử trùng. Các cột cùng vị trí có cùng kiểu theo schema. UNION thông thường xóa các dòng bằng nhau, vi phạm yêu cầu giữ mọi lần xuất hiện kể cả NULL.'
}
EDITORIALS.update(ADVANCED_EDITORIALS)
for entry in PROBLEMS:
    number=int(entry['id'].split('-',1)[0]);folder=ROOT/entry['id']
    manifest=json.loads((folder/'manifest.json').read_text(encoding='utf-8'))
    sections=[f"# Hướng dẫn {entry['title']}",'',EDITORIALS[number],'','## Truy vấn tham chiếu','']
    for dialect,query in manifest['referenceSolutions'].items():
        sections += [f'### {dialect}','', '```sql',query,'```','']
    sections += ['## Kiểm chứng','', 'Các bộ biên trong manifest kiểm tra các lỗi nêu trên. Bảng expected được tính bằng hàm Python độc lập trong generate_catalog.py. Lời giải tham chiếu và mutant cần chạy trên cả PostgreSQL và MySQL thật trước khi xuất bản; văn bản hướng dẫn này không phải bằng chứng engine đã chạy.','']
    (folder/'editorial.md').write_text('\n'.join(sections),encoding='utf-8')
