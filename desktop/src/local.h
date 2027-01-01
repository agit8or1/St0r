// Only contact the local UrBackup service. Check the owner of the actual
// server-side TCP connection before sending the client's access parameter.
struct Addr {unsigned short family,port;U addr;I zero;};
static U table[262144];
static char response[1048577];
static wchar_t base[340];
static H job;
static int command,requestedPage,selectedLog,offset,requestedLog;
static bool network;
static W why; // the step the last failed request stopped at
bool equal(const char*s,const char*t){while(*s&&*s==*t){s++;t++;}return *s==*t;}
void number(wchar_t*d,I n){if(n>=10)number(d,n/10);int i=len(d);d[i]=48+n%10;d[i+1]=0;}
#include "format.h"
struct Data{
 bool ok,admin;Link link;int caps,active,percent,kind,rows,logid;
 wchar_t server[160],last[64],when[48];char action[32];wchar_t lines[250][256];
 int ids[250]; W error,result;
};
static Data buffers[2];static Data *live=buffers,*pending=buffers+1;
void clear(H ptr,U n){volatile unsigned char* p=(volatile unsigned char*)ptr;while(n--)*p++=0;}
void add(char*d,const char*s){while(*d)d++;while(*s)*d++=*s++;*d=0;}
// UTF-8 to UTF-16, cut at a character boundary when it does not fit (the conversion fails as a whole otherwise,
// which left the text empty). At most 3 bytes per UTF-16 unit can fill the buffer, so n is capped first.
void utf(wchar_t*d,int size,const char*s,int n){
 if(n>(size-1)*3){n=(size-1)*3;while(n>0&&(s[n]&0xC0)==0x80)--n;}
 int k=0;
 while(n>0&&!(k=MultiByteToWideChar(65001,0,s,n,d,size-1))){--n;while(n>0&&(s[n]&0xC0)==0x80)--n;}
 d[k]=0;
}
bool peer(I sock,Addr remote){
 Addr local{};int sz=16;if(getsockname(sock,&local,&sz))return false;
 H mgr=OpenSCManagerW(nullptr,nullptr,1);if(!mgr)return false;
 H svc=OpenServiceW(mgr,L"UrBackupClientBackend",4);U st[9]={},needed=0;
 bool ok=svc&&QueryServiceStatusEx(svc,0,st,sizeof st,&needed)&&st[1]==4&&st[7];
 if(svc)CloseServiceHandle(svc);
 CloseServiceHandle(mgr);if(!ok)return false;
 U size=sizeof table;if(GetExtendedTcpTable(table,&size,0,2,5,0)||table[0]>(sizeof(table)-4)/24)return false;
 for(U i=0;i<table[0];++i){U*r=table+1+i*6;
 if(r[0]==5&&r[1]==remote.addr&&(r[2]&65535)==remote.port&&r[3]==local.addr&&(r[4]&65535)==local.port&&r[5]==st[7])return true;}
 return false;
}
bool receive(I s,char*d,int n){U start=GetTickCount();while(n>0){int k=recv(s,d,n,0);if(k<=0||GetTickCount()-start>4500)return false;d+=k;n-=k;}return true;}
bool request(const char*cmd,bool logs=false,const char*args=""){
 response[0]=0;why=L"The UrBackup service on this computer does not accept connections.";
 Addr addr{2,10123,0x0100007f,0};I s=socket(2,1,6);if(s==-1)return false;
 int ms=2200;bool success=false;char msg[896]={};wchar_t path[380]={};
 do{
 if(setsockopt(s,65535,0x1006,&ms,4)||setsockopt(s,65535,0x1005,&ms,4)||connect(s,&addr,16))break;
 why=L"Cannot confirm that the UrBackup service answers on its port.";if(!peer(s,addr))break;
 why=L"This Windows account cannot read UrBackup's access file.";
 append(path,base);append(path,logs?L"\\pw_change.txt":L"\\pw.txt");
 H f=CreateFileW(path,0x80000000,1,nullptr,3,128,nullptr);if(f==(H)-1)break;
 add(msg+4,cmd);add(msg+4,"#pw=");int n=4;while(msg[n])n++;
 U got=0;bool read=ReadFile(f,msg+n,512,&got,nullptr);CloseHandle(f);if(!read||!got||got>=512)break;
 n+=got;while(n>4&&(msg[n-1]=='\r'||msg[n-1]=='\n'))msg[--n]=0;
 why=L"The UrBackup service did not answer.";
 add(msg+n,args);while(msg[n])n++;
 for(int i=0;i<4;i++)msg[i]=char((n-4)>>(8*i));
 if(send(s,msg,n,0)!=n)break;
 U amount=0;if(!receive(s,(char*)&amount,4)||amount>=1048576||!receive(s,response,amount))break;
 response[amount]=0;success=true;why=nullptr;
 }while(false);
 clear(msg,sizeof msg);closesocket(s);return success;
}
// Bounded JSON reader for the status and directory responses.
const char* space(const char*p){while(p&&*p&&*p<=32&&*p>0)p++;return p;}
const char* skip(const char*p){
 p=space(p);if(!p||!*p)return nullptr;
 bool quote=false;int depth=0;
 do{char c=*p++;if(quote&&c=='\\'){if(!*p)return nullptr;p++;continue;}
 if(c=='"'){quote=!quote;if(!quote&&!depth)return p;continue;}
 if(!quote){if(c=='{'||c=='[')depth++;else if(c=='}'||c==']'){if(--depth==0)return p;if(depth<0)return nullptr;}
 if(!depth&&(*p==','||*p==']'||*p=='}'||*p<=32))return p;}}
 while(*p);return nullptr;
}
const char* field(const char*p,const char*key){
 p=space(p);if(!p||*p!='{')return nullptr;p=space(p+1);
 while(p&&*p=='"'){const char*q=space(skip(p));if(!q||*q!=':')break;
 const char*a=p+1,*b=key;while(*b&&*a==*b){a++;b++;}
 p=space(q+1);if(!*b&&*a=='"')return p;
 p=space(skip(p));if(!p||*p!=',')break;p=space(p+1);}
 return nullptr;
}
I numeric(const char*p){if(!p||*p<'0'||*p>'9')return -1;I v=0;while(*p>='0'&&*p<='9'){if(v>2147483647)return -1;v=v*10+*p++-48;}return v;}
const char* first(const char*p){if(!p||*p!='[')return nullptr;p=space(p+1);return *p=='{'?p:nullptr;}
const char* next(const char*p){p=space(skip(p));if(!p||*p!=',')return nullptr;p=space(p+1);return *p=='{'?p:nullptr;}
void decode(wchar_t*d,int max,const char*p){
 *d=0;if(!p||*p!='"')return;
 p++;int n=0;while(*p&&*p!='"'&&n<max-1){
 if(*p=='\\'){p++;if(!*p)break;
 if(*p=='u'){U v=0;for(int j=0;j<4;j++){char c=*++p;if(!c)return;v=v*16+(c<='9'?c-48:(c|32)-87);}d[n++]=v>=32?v:32;}
 else d[n++]=(*p=='\\'||*p=='/'||*p=='"')?*p:32;
 p++;}
 else {const char*q=p;while(*p&&*p!='"'&&*p!='\\')p++;utf(d+n,max-n,q,p-q);n=len(d);}
 d[n]=0;}
}
void date(wchar_t*d,I stamp){
 I utc=(stamp+11644473600LL)*10000000LL;Time u{},t{};
 if(!FileTimeToSystemTime(&utc,&u)||!SystemTimeToTzSpecificLocalTime(nullptr,&u,&t))return;
 number(d,t.d);append(d,L"/");number(d,t.m);append(d,L"/");number(d,t.y);append(d,L"   ");
 if(t.h<10)append(d,L"0");
 number(d,t.h);append(d,L":");if(t.min<10)append(d,L"0");number(d,t.min);
}
bool permitted(int caps,int id){
 int mask=id==20?1028:id==21?516:id==22?328:id==23?131144:id==24||id==25?2:id==12?16:id==13?32768:id==14?81920:id==15?1:id==11?32:0;
 return caps>=0&&!(caps&mask);
}
const char* operation(int id){return id==20?"START BACKUP FULL":id==21?"START BACKUP INCR":id==22?"START IMAGE FULL":id==23?"START IMAGE INCR":id==24?"PAUSE true":"PAUSE false";}
W title(int id){return id==20?L"Full file backup":id==21?L"Incremental file backup":id==22?L"Full image backup":id==23?L"Incremental image backup":id==24?L"Pause":L"Resume";}
U worker(H){
 Data&d=*pending;clear(&d,sizeof d);d.caps=-1;d.percent=-1;d.kind=requestedPage;d.logid=requestedLog;
 d.error=L"Cannot verify the local UrBackup connection.";
 if(!request("STATUS DETAIL")){d.error=why;return 0;}
 d.error=L"The UrBackup service sent an answer this app does not understand.";if(!skip(response))return 0;
 I bits=numeric(field(response,"capability_bits"));if(bits<0||bits>2147483647)return 0;
 d.caps=bits;d.ok=true;d.error=nullptr;
 // Set when the server reports a finished file backup. It starts empty after (re)installing the client, while the web
 // interface still knows earlier backups; image backups are not recorded here.
 I last=numeric(field(response,"last_backup_time"));
 if(last>0&&last<32503680000LL){I now;GetSystemTimeAsFileTime(&now);ago(d.last,now/10000000LL-11644473600LL-last);date(d.when,last);}
 else append(d.last,L"None since installation");
 // Without this channel UrBackup starts nothing from here and reports every backup as not permitted.
 const char*server=first(field(response,"servers"));decode(d.server,160,field(server,"name"));
 auto net=field(response,"internet_connected");d.link=linkState(server,net&&*net=='t',field(response,"internet_status"));
 if(!d.server[0])append(d.server,serverText(d.link));
 for(auto p=first(field(response,"running_processes"));p;p=next(p)){
 if(!d.active){auto a=field(p,"action");if(a&&*a=='"')for(int i=0;i<31&&a[i+1]&&a[i+1]!='"';i++)d.action[i]=a[i+1];d.percent=numeric(field(p,"percent_done"));}
 ++d.active;}
 if(command>=20&&command<=25){
 if(!permitted(d.caps,command)||(command>=24&&!d.active))d.result=L"Action currently unavailable.";
 else if(!request(operation(command)))d.result=L"Result unknown. Check status before retrying.";
 else d.result=equal(response,"OK")?L"Request accepted by UrBackup.":equal(response,"RUNNING")?L"Already running.":equal(response,"NO SERVER")?d.link==Waiting||d.link==Ready?L"The server is not ready yet. Try again shortly.":L"No server connected.":L"Request not accepted.";
 }
 if(d.kind==4&&permitted(d.caps,12)){
 if(!request("GET BACKUP DIRS")||!field(response,"dirs"))d.error=L"Paths unavailable.";
 else for(auto p=first(field(response,"dirs"));p&&d.rows<250;p=next(p)){
 auto v=field(p,"virtual_client");if(v&&*v!='n')continue;
 decode(d.lines[d.rows],256,field(p,"path"));if(*d.lines[d.rows])d.rows++;}
 }
 if(d.kind==3){
 if(!permitted(d.caps,11)){d.error=L"Logs disabled by policy.";return 0;}
 char args[64]={};if(d.logid){add(args,"&logid=");int k=7;int divisor=1;while(d.logid/divisor>=10)divisor*=10;
 while(divisor){args[k++]=48+d.logid/divisor%10;divisor/=10;}add(args,"&loglevel=0");}
 if(!request(d.logid?"GET LOGDATA":"GET LOGPOINTS",true,args)){d.error=L"UrBackup shows logs to administrators only.";d.admin=true;return 0;}
 for(const char*p=response;*p&&d.rows<250;){const char*q=p;while(*q&&*q!='\n')q++;const char*r=p;while(r<q&&*r!='-')r++;
 I id=numeric(p);if(r<q&&id>=0&&id<=2147483647){d.ids[d.rows]=id;utf(d.lines[d.rows++],256,d.logid?p:r+1,d.logid?q-p:q-r-1);}
 p=*q?q+1:q;}
 if(!d.rows&&*response)d.error=L"Log format or access not supported.";
 }
 clear(response,sizeof response);return 0;
}
