import os, re, sys, json, csv, io, hashlib, secrets, logging
from datetime import datetime as DT, timedelta as TD
import pymysql, certifi
from dotenv import load_dotenv
from fastapi import FastAPI, Request, HTTPException, Body
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware

logging.basicConfig(filename='audit.log', level=logging.INFO, format='%(asctime)s %(message)s')
load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)),'.env'))
def db():
    host=os.getenv('DB_HOST','localhost')
    cfg=dict(host=host, port=int(os.getenv('DB_PORT','4000')), user=os.getenv('DB_USER','root'), password=os.getenv('DB_PASSWORD',''),
        database=os.getenv('DB_NAME','hospital_db'), cursorclass=pymysql.cursors.DictCursor, connect_timeout=15)
    if host not in('localhost','127.0.0.1'):  # TiDB Cloud needs a verified TLS connection
        cfg.update(ssl_ca=os.getenv('DB_CA') or certifi.where(), ssl_verify_cert=True, ssl_verify_identity=True)
    return pymysql.connect(**cfg)
def q(c, sql, a=()):
    c.execute(sql, a); return c.fetchall()
def one(c, sql, a=()):
    r=q(c,sql,a); return r[0] if r else None
def bad(msg, code=400): raise HTTPException(code, msg)

SHIFT=['MORNING','EVENING','NIGHT']; GROUPS=['A+','A-','B+','B-','AB+','AB-','O+','O-']; SEX=['Male','Female']
D='ref:departments'; P='ref:patients'; DR='ref:doctors'
# table: (primary key, id prefix, date column, fields)
T={
'patients':('patient_id','PAT',None,dict(name='text',gender=SEX,age='int',phone='tel',blood_group=GROUPS,is_blood_donor='bool')),
'appointments':('appointment_id','APT','appointment_date',dict(patient_id=P,dept_id=D,doctor_id=DR,appointment_date='datetime',status=['SCHEDULED','COMPLETED','CANCELLED','NO_SHOW'])),
'admissions':('admission_id','ADM','admission_date',dict(patient_id=P,dept_id=D,doctor_id=DR,admission_date='datetime')),
'discharges':('discharge_id','DIS','discharge_date',dict(admission_id='ref:admissions',discharge_date='datetime',summary='text')),
'births':('birth_id','BIR','birth_date',dict(mother_patient_id=P,dept_id=D,birth_date='datetime',baby_gender=SEX,weight_kg='number')),
'deaths':('death_id','DTH','death_date',dict(patient_id=P,admission_id='ref:admissions',death_date='datetime',cause='text')),
'blood_bank':('blood_bank_id','BLD','collected_at',dict(donor_patient_id=P,bags_count='int',collected_at='datetime',status=['AVAILABLE','USED','EXPIRED'])),
'billing':('bill_id','BIL','billed_at',dict(source_type=['APPOINTMENT','BIRTH','DEATH','DISCHARGE'],source_id='text',amount_bdt='number',payment_status=['PENDING','PARTIAL','PAID'])),
'departments':('dept_id','DEP',None,dict(name='text',floor='int',is_clinical='bool')),
'doctors':('doctor_id','DOC',None,dict(name='text',dept_id=D,specialization='text',phone='tel')),
'nurses':('nurse_id','NUR',None,dict(name='text',dept_id=D,shift=SHIFT,phone='tel')),
'staff':('staff_id','STF',None,dict(name='text',dept_id=D,role='text',shift=SHIFT+['FULL_TIME'],phone='tel'))}
ALL=list(T)
ROLES={ # (can view, can create/update)
'admin':(ALL,ALL),
'manager':(ALL,['departments','doctors','nurses','staff']),
'receptionist':(['patients','appointments','admissions','doctors','departments','billing'],['patients','appointments','admissions','billing']),
'doctor':(['patients','appointments','admissions','discharges','births','deaths','doctors','departments'],['discharges','births','deaths']),
'nurse':(['patients','admissions','births','blood_bank','doctors','departments'],['births','blood_bank']),
'accountant':(['billing','patients'],['billing'])}

def hashpw(p,salt): return hashlib.pbkdf2_hmac('sha256',p.encode(),bytes.fromhex(salt),200000).hex()
def users(): return json.load(open('users.json')) if os.path.exists('users.json') else {}

app=FastAPI(docs_url=None, redoc_url=None)
app.add_middleware(SessionMiddleware, secret_key=os.getenv('SECRET_KEY') or secrets.token_hex(32), same_site='strict', max_age=8*3600)
def me(r):
    u=r.session.get('user')
    if not u or u not in users(): bad('Please sign in',401)
    return u, ROLES[users()[u]['role']]
def need(r,t,write=False):
    u,perm=me(r)
    if t not in T or t not in perm[write]: bad('Your role cannot do this',403)
    return u

@app.post('/api/login')
def login(r:Request, b:dict=Body(...)):
    u=users().get(b.get('username',''))
    if not u or not secrets.compare_digest(hashpw(str(b.get('password','')),u['salt']),u['hash']): bad('Wrong username or password',401)
    r.session['user']=b['username']; return {}
@app.post('/api/logout')
def logout(r:Request): r.session.clear(); return {}
@app.get('/api/meta')
def meta(r:Request):
    u,(view,edit)=me(r)
    return {'user':u,'role':users()[u]['role'],'view':view,'edit':edit,'tables':{t:{'pk':v[0],'date':v[2],'fields':v[3]} for t,v in T.items()}}

REFS={'patient_id':('patients','patient_id'),'donor_patient_id':('patients','patient_id'),'mother_patient_id':('patients','patient_id'),
      'doctor_id':('doctors','doctor_id'),'dept_id':('departments','dept_id')}
def columns(c,t): return [x['Field'] for x in q(c,f'SHOW COLUMNS FROM {t}')]
def listing(c,t,p):
    pk,_,date,_=T[t]; cols=columns(c,t)
    subs={k:f'(SELECT name FROM {rt} x WHERE x.{rk}=t.{k})' for k,(rt,rk) in REFS.items() if k in cols and k!=pk}
    sel=['t.*']+[f'{s} AS {k}__name' for k,s in subs.items()]
    where=['1=1']; args=[]; by=p.get('by') if p.get('by') in cols else ''; text=p.get('q','').strip(); pick=p.get('pick','')
    if by and pick!='': where.append(f't.{by}=%s'); args.append(pick)
    if text:
        like='%'+text+'%'
        if by:
            where.append(f'(t.{by} LIKE %s'+(f' OR {subs[by]} LIKE %s' if by in subs else '')+')'); args+=[like]*(2 if by in subs else 1)
        else:
            where.append(f"CONCAT_WS(' ',{','.join(['t.'+k for k in cols]+list(subs.values()))}) LIKE %s"); args.append(like)
    if date and p.get('from'): where.append(f't.{date}>=%s'); args.append(p['from'])
    if date and p.get('to'): where.append(f't.{date}<DATE_ADD(%s,INTERVAL 1 DAY)'); args.append(p['to'])
    sort=p.get('sort') if p.get('sort') in cols else (date or pk)
    sql=f"SELECT {','.join(sel)} FROM {t} t WHERE {' AND '.join(where)}"
    total=one(c,f'SELECT COUNT(*) n FROM ({sql}) z',args)['n']
    page='' if p.get('export') else f' LIMIT 20 OFFSET {(max(1,int(p.get("page",1)))-1)*20}'
    rows=q(c,f"{sql} ORDER BY t.{sort} {'ASC' if p.get('dir')=='asc' else 'DESC'}{page}",args)
    if t=='blood_bank':
        for x in rows:
            if x['status']=='AVAILABLE' and x['expires_at']<=DT.now(): x['status']='EXPIRED'
    return rows,total

@app.get('/api/data/{t}')
def data(t:str,r:Request):
    u=need(r,t); p=dict(r.query_params)
    with db() as con, con.cursor() as c: rows,total=listing(c,t,p)
    if p.get('export'):
        s=io.StringIO()
        if rows:
            w=csv.DictWriter(s,rows[0].keys()); w.writeheader()
            for x in rows: w.writerow({k:("'"+v if isinstance(v,str) and v[:1] in '=+-@' and k not in('blood_group',) else v) for k,v in x.items()})
        logging.info('%s export %s',u,t)
        return Response('\ufeff'+s.getvalue(),media_type='text/csv',headers={'Content-Disposition':f'attachment; filename={t}.csv'})
    return {'rows':rows,'total':total}

@app.get('/api/lookup/{t}')
def lookup(t:str,r:Request,dept:str='',gender:str='',all:str=''):
    u,(view,edit)=me(r)
    if t not in ('patients','doctors','departments','admissions') or not (t in view or any('ref:'+t in T[e][3].values() for e in edit)): bad('Not allowed',403)
    pk=T[t][0]
    with db() as con, con.cursor() as c:
        if t=='admissions':
            return q(c,"SELECT a.admission_id id, CONCAT(p.name,' (',a.status,')') label FROM admissions a JOIN patients p USING(patient_id) ORDER BY a.status<>'ADMITTED', a.admission_date DESC")
        w,a='',[]
        if t=='doctors' and dept: w,a='WHERE dept_id=%s',[dept]
        if t=='patients' and gender: w,a='WHERE gender=%s',[gender]
        if t=='departments' and not (all and 'staff' in edit): w='WHERE is_clinical=TRUE'   # administration is only for staff records
        return q(c,f'SELECT {pk} id, name label FROM {t} {w} ORDER BY name',a)

@app.get('/api/values/{t}/{col}')
def values(t:str,col:str,r:Request):
    need(r,t)
    with db() as con, con.cursor() as c:
        if col not in columns(c,t): bad('Unknown attribute')
        rt,rk=REFS.get(col,(None,None)) if col!=T[t][0] else (None,None)
        if rt: sql=f"SELECT DISTINCT x.{col} v, n.name label FROM {t} x LEFT JOIN {rt} n ON n.{rk}=x.{col}"+(' WHERE n.is_clinical=TRUE' if rt=='departments' else '')+f' ORDER BY n.name, x.{col}'
        else: sql=f'SELECT DISTINCT {col} v, NULL label FROM {t} ORDER BY {col}'
        return q(c,sql+' LIMIT 2000')

# ---------- business rules: one validator per table ----------
def when(d,k): return DT.fromisoformat(str(d[k]))
def get_patient(c,pid): return one(c,'SELECT * FROM patients WHERE patient_id=%s',[pid]) or bad('Patient not found')
def ensure_alive(p,at):
    if p['death_date'] and at>=p['death_date']: bad('This patient has a death record before that date')
def ensure_doctor_in_dept(c,d):
    if not one(c,'SELECT 1 x FROM doctors WHERE doctor_id=%s AND dept_id=%s',[d['doctor_id'],d['dept_id']]): bad('That doctor is not in the selected department')

def v_appointments(c,d,old,now):
    p=get_patient(c,d['patient_id']); at=when(d,'appointment_date'); ensure_alive(p,at); ensure_doctor_in_dept(c,d)
    if not old and p['death_date']: bad('Deceased patients cannot get new appointments')
    if d['status']=='SCHEDULED' and at<now: bad('A scheduled appointment must be in the future')
    if d['status']=='COMPLETED' and at>now: bad('A future appointment cannot be completed')
    if d['status']!='CANCELLED' and one(c,"SELECT 1 x FROM appointments WHERE appointment_date=%s AND (doctor_id=%s OR patient_id=%s) AND status<>'CANCELLED' AND appointment_id<>%s",
            [at,d['doctor_id'],d['patient_id'],old['appointment_id'] if old else '']): bad('The doctor or patient already has an appointment at that time')

def v_admissions(c,d,old,now):
    p=get_patient(c,d['patient_id']); at=when(d,'admission_date'); ensure_alive(p,at); ensure_doctor_in_dept(c,d)
    if at>now: bad('Admission date cannot be in the future')
    if old and (old['status']!='ADMITTED' or old['patient_id']!=d['patient_id']): bad('Closed admissions and the patient on an admission cannot be changed')
    if not old:
        if p['death_date']: bad('Deceased patients cannot be admitted')
        if one(c,"SELECT 1 x FROM admissions WHERE patient_id=%s AND status='ADMITTED'",[d['patient_id']]): bad('Patient is already admitted')
        d['status']='ADMITTED'

def closing(c,d,old,now,col):  # shared by discharges and deaths
    a=one(c,'SELECT * FROM admissions WHERE admission_id=%s',[d['admission_id']]) or bad('Admission not found')
    if not a['admission_date']<when(d,col)<=now: bad('Date must be after admission and not in the future')
    if old and old['admission_id']!=d['admission_id']: bad('The admission cannot be changed')
    if not old and a['status']!='ADMITTED': bad('This admission is already closed')
    return a
def v_discharges(c,d,old,now): d['patient_id']=closing(c,d,old,now,'discharge_date')['patient_id']
def v_deaths(c,d,old,now):
    a=closing(c,d,old,now,'death_date')
    if a['patient_id']!=d['patient_id']: bad('Admission belongs to another patient')
    d['dept_id']=a['dept_id']

def v_births(c,d,old,now):
    p=get_patient(c,d['mother_patient_id']); ensure_alive(p,when(d,'birth_date'))
    if p['gender']!='Female': bad('Mother must be a female patient')
    if when(d,'birth_date')>now or not 0.3<=float(d['weight_kg'])<=7: bad('Check the birth date and weight (0.3 to 7 kg)')

def v_blood_bank(c,d,old,now):
    p=get_patient(c,d['donor_patient_id']); at=when(d,'collected_at'); ensure_alive(p,at)
    if not p['is_blood_donor'] or not 18<=p['age']<=60: bad('Donor must be a registered donor aged 18 to 60')
    if at>now or not 1<=int(d['bags_count'])<=2: bad('Use a past date and 1 or 2 bags')
    if one(c,'SELECT 1 x FROM blood_bank WHERE donor_patient_id=%s AND blood_bank_id<>%s AND ABS(DATEDIFF(collected_at,%s))<120',[d['donor_patient_id'],old['blood_bank_id'] if old else '',at]): bad('Donations must be at least 120 days apart')
    d.update(donor_phone=p['phone'],blood_group=p['blood_group'],expires_at=at+TD(days=42))
    if d['status']=='AVAILABLE' and d['expires_at']<=now: bad('Expired blood cannot be marked available')

SOURCES={'APPOINTMENT':('appointments','appointment_id','patient_id'," AND status IN ('SCHEDULED','COMPLETED')"),'BIRTH':('births','birth_id','mother_patient_id',''),
         'DEATH':('deaths','death_id','patient_id',''),'DISCHARGE':('discharges','discharge_id','patient_id','')}
def v_billing(c,d,old,now):
    if float(d['amount_bdt'])<=0: bad('Amount must be above zero')
    if old:
        if old['payment_status']=='PAID': bad('Paid bills are locked')
        if any(str(d[k])!=str(old[k]) for k in('source_type','source_id')) or float(d['amount_bdt'])!=float(old['amount_bdt']): bad('Only the payment status can change')
        return
    tbl,key,col,extra=SOURCES[d['source_type']]
    s=one(c,f'SELECT {col} p FROM {tbl} WHERE {key}=%s{extra}',[d['source_id']]) or bad('No matching (active) source record')
    if one(c,'SELECT 1 x FROM billing WHERE source_type=%s AND source_id=%s',[d['source_type'],d['source_id']]): bad('This service is already billed')
    d.update(patient_id=s['p'],billed_at=now)

VALIDATORS={'appointments':v_appointments,'admissions':v_admissions,'discharges':v_discharges,'deaths':v_deaths,'births':v_births,'blood_bank':v_blood_bank,'billing':v_billing}
def check(c,t,d,old):
    for k,v in T[t][3].items():
        if v=='tel' and not re.fullmatch(r'01\d{9}',str(d[k])): bad('Phone must be 11 digits starting with 01')
        if isinstance(v,list) and d[k] not in v: bad(f'Invalid {k}')
        if v=='int' and int(d[k])<0: bad(f'{k} cannot be negative')
    if 'dept_id' in d and t!='staff' and not one(c,'SELECT 1 x FROM departments WHERE dept_id=%s AND is_clinical=TRUE',[d['dept_id']]): bad('Choose a clinical department')
    if t in VALIDATORS: VALIDATORS[t](c,d,old,DT.now())

def save(r,t,body,rid=None):
    u=need(r,t,True); pk,prefix,_,fields=T[t]
    d={k:body.get(k) for k in fields}
    if any(v is None or str(v).strip()=='' for v in d.values()): bad('Fill in every field')
    con=db()
    try:
        with con.cursor() as c:
            if not one(c,"SELECT GET_LOCK('hms_write',5) ok")['ok']: bad('System busy, try again')
            con.commit()
            old=one(c,f'SELECT * FROM {t} WHERE {pk}=%s',[rid]) if rid else None
            if rid and not old: bad('Record not found',404)
            check(c,t,d,old)
            if old:
                c.execute(f"UPDATE {t} SET {','.join(k+'=%s' for k in d)} WHERE {pk}=%s",[*d.values(),rid])
            else:
                last=one(c,f'SELECT {pk} i FROM {t} ORDER BY LENGTH({pk}) DESC,{pk} DESC LIMIT 1')
                m=re.fullmatch(r'(\D*)(\d+)',last['i']) if last else None
                rid=m[1]+str(int(m[2])+1).zfill(len(m[2])) if m else prefix+'00001'
                d[pk]=rid
                c.execute(f"INSERT INTO {t} ({','.join(d)}) VALUES ({','.join(['%s']*len(d))})",list(d.values()))
            if t=='discharges' and not old:
                c.execute("UPDATE admissions SET status='DISCHARGED' WHERE admission_id=%s",[d['admission_id']])
            if t=='deaths':
                c.execute('UPDATE patients SET death_date=%s WHERE patient_id=%s',[d['death_date'],d['patient_id']])
                c.execute("UPDATE admissions SET status='DECEASED' WHERE admission_id=%s",[d['admission_id']])
                c.execute("UPDATE appointments SET status='CANCELLED' WHERE patient_id=%s AND status='SCHEDULED' AND appointment_date>=%s",[d['patient_id'],d['death_date']])
            if t=='patients' and old:
                c.execute('UPDATE blood_bank SET donor_phone=%s,blood_group=%s WHERE donor_patient_id=%s',[d['phone'],d['blood_group'],rid])
        con.commit(); logging.info('%s %s %s %s %s',u,'update' if old else 'create',t,rid,d)
        return {'id':rid}
    except pymysql.err.IntegrityError: bad('Duplicate or linked value (for example, the phone number is already used)')
    except (ValueError,pymysql.err.DataError): bad('Invalid value in the form')
    finally: con.close()
@app.post('/api/data/{t}')
def create(t:str,r:Request,b:dict=Body(...)): return save(r,t,b)
@app.put('/api/data/{t}/{rid}')
def update(t:str,rid:str,r:Request,b:dict=Body(...)): return save(r,t,b,rid)

@app.get('/api/patient/{pid}')
def profile(pid:str,r:Request):
    need(r,'patients'); view=me(r)[1][0]
    with db() as con, con.cursor() as c:
        out={'patient':one(c,'SELECT * FROM patients WHERE patient_id=%s',[pid]) or bad('Patient not found',404),'history':{}}
        for t,col in [('appointments','patient_id'),('admissions','patient_id'),('discharges','patient_id'),('births','mother_patient_id'),('deaths','patient_id'),('billing','patient_id'),('blood_bank','donor_patient_id')]:
            if t in view: out['history'][t]=q(c,f'SELECT * FROM {t} WHERE {col}=%s',[pid])
    return out

@app.get('/api/stats')
def stats(r:Request):
    view=me(r)[1][0]; f=r.query_params; out={'cards':{},'charts':{},'lists':{}}
    def flt(t):
        date=T[t][2]; w=['1=1']; a=[]; dept=f.get('dept')
        if date and f.get('from'): w.append(f'{date}>=%s'); a.append(f['from'])
        if date and f.get('to'): w.append(f'{date}<DATE_ADD(%s,INTERVAL 1 DAY)'); a.append(f['to'])
        if dept:
            if t in('appointments','admissions','births','deaths','doctors','nurses','staff','departments'): w.append('dept_id=%s'); a.append(dept)
            if t=='discharges': w.append('admission_id IN (SELECT admission_id FROM admissions WHERE dept_id=%s)'); a.append(dept)
            if t=='patients':
                w.append('patient_id IN (SELECT patient_id FROM appointments WHERE dept_id=%s UNION SELECT patient_id FROM admissions WHERE dept_id=%s)'); a+=[dept,dept]
        return ' AND '.join(w),a
    with db() as con, con.cursor() as c:
        def card(label,t,expr='COUNT(*)',extra='1=1',dated=True):
            if t in view:
                w,a=flt(t) if dated else ('1=1',[])
                out['cards'][label]=one(c,f'SELECT COALESCE({expr},0) n FROM {t} WHERE {w} AND {extra}',a)['n']
        for t in ['patients','doctors','nurses','staff','departments','discharges','births','deaths']: card('Total '+t,t)
        card("Today's appointments",'appointments',extra="DATE(appointment_date)=CURDATE() AND status<>'CANCELLED'",dated=False)
        card('Admitted now','admissions',extra="status='ADMITTED'",dated=False)
        card('Available blood bags','blood_bank','SUM(bags_count)',"status='AVAILABLE' AND expires_at>NOW()",False)
        card('Revenue from paid bills (BDT)','billing','SUM(amount_bdt)',"payment_status='PAID'")
        for s in ['PAID','PARTIAL','PENDING']: card(s.title()+' bills','billing',extra=f"payment_status='{s}'")
        def chart(title,t,group,expr='COUNT(*)',extra='1=1'):
            if t in view:
                w,a=flt(t)
                out['charts'][title]=q(c,f'SELECT {group} k, {expr} v FROM {t} WHERE {w} AND {extra} GROUP BY k ORDER BY k',a)
        chart('Patients by gender','patients','gender')
        chart('Patients by age','patients',"CASE WHEN age<18 THEN '00-17' WHEN age<35 THEN '18-34' WHEN age<50 THEN '35-49' WHEN age<65 THEN '50-64' ELSE '65+' END")
        chart('Patients by blood group','patients','blood_group')
        chart('Blood donors','patients',"IF(is_blood_donor,'Donor','Non-donor')")
        for t in ['appointments','admissions']:
            chart(t.title()+' by department',t,'dept_id')
            chart('Patients by department ('+t+')',t,'dept_id','COUNT(DISTINCT patient_id)')
        chart('Appointments by doctor','appointments','doctor_id')
        for t in ['admissions','discharges','births','deaths']: chart('Monthly '+t,t,f"DATE_FORMAT({T[t][2]},'%%Y-%%m')")
        chart('Births by baby gender','births','baby_gender')
        chart('Available blood by group (bags)','blood_bank','blood_group','SUM(bags_count)',"status='AVAILABLE' AND expires_at>NOW()")
        chart('Monthly paid revenue','billing',"DATE_FORMAT(billed_at,'%%Y-%%m')",'SUM(amount_bdt)',"payment_status='PAID'")
        chart('Billed amount by service','billing','source_type','SUM(amount_bdt)')
        chart('Bills by payment status','billing','payment_status')
        names={x['i']:x['name'] for x in q(c,'SELECT dept_id i,name FROM departments UNION ALL SELECT doctor_id,name FROM doctors')}
        for title,rows in out['charts'].items():
            if 'by department' in title or 'by doctor' in title:
                for x in rows: x['k']=names.get(x['k'],x['k'])
        for title,t,sql in [('Upcoming appointments','appointments',"SELECT appointment_id,patient_id,appointment_date FROM appointments WHERE status='SCHEDULED' AND appointment_date>=NOW() ORDER BY appointment_date LIMIT 5"),
            ('Recent admissions','admissions','SELECT admission_id,patient_id,admission_date,status FROM admissions ORDER BY admission_date DESC LIMIT 5'),
            ('Recent discharges','discharges','SELECT discharge_id,patient_id,discharge_date FROM discharges ORDER BY discharge_date DESC LIMIT 5'),
            ('Newest patient IDs','patients','SELECT patient_id,name FROM patients ORDER BY LENGTH(patient_id) DESC,patient_id DESC LIMIT 5')]:
            if t in view: out['lists'][title]=q(c,sql)
    return out

if __name__=='__main__':
    if len(sys.argv)==4 and sys.argv[1]=='adduser' and sys.argv[3] in ROLES:
        import getpass
        u=users(); salt=secrets.token_hex(16); u[sys.argv[2]]={'role':sys.argv[3],'salt':salt,'hash':hashpw(getpass.getpass(),salt)}
        json.dump(u,open('users.json','w')); print('Saved')
    else: print('Usage: python app.py adduser NAME '+'|'.join(ROLES))
app.mount('/',StaticFiles(directory=os.path.join(os.path.dirname(__file__),'static'),html=True))
