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
 I done,total,speed,eta; // of the running operation; 0 or less: unknown
 wchar_t detail[256];
 wchar_t server[160],last[64],when[96];char action[32];wchar_t lines[2000][256];
 int ids[2000];int local[250],remote[250]; // History: the backup's id for this account, and in St0r (negative: an image); 0: none
 I sizes[2000];bool dirs[2000]; // the files of an opened backup
 int browse;bool more;wchar_t path[1100]; W error,result;Source source;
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
bool receive(I s,char*d,int n,U limit){U start=GetTickCount();while(n>0){int k=recv(s,d,n,0);if(k<=0||GetTickCount()-start>limit)return false;d+=k;n-=k;}return true;}
static char msg[48000]; // only the worker sends requests, one at a time
// `wait`: how long the answer may take, in milliseconds. Answers that come from the server take longer.
bool request(const char*cmd,bool logs=false,const char*args="",int wait=2200){
 response[0]=0;why=L"The UrBackup service on this computer does not accept connections.";
 Addr addr{2,10123,0x0100007f,0};I s=socket(2,1,6);if(s==-1)return false;
 bool success=false;wchar_t path[380]={};clear(msg,sizeof msg);
 do{
 if(setsockopt(s,65535,0x1006,&wait,4)||setsockopt(s,65535,0x1005,&wait,4)||connect(s,&addr,16))break;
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
 U amount=0,limit=wait+2300;if(!receive(s,(char*)&amount,4,limit)||amount>=1048576||!receive(s,response,amount,limit))break;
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
I numeric(const char*p){if(!p||*p<'0'||*p>'9')return -1;I v=0;while(*p>='0'&&*p<='9'){if(v>100000000000000LL)return -1;v=v*10+*p++-48;}return v;}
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
// The file backups on the server that this Windows account may open, asked as UrBackup's own programs do: through the
// local service, which adds this computer's key, with the access tokens UrBackup keeps for this account. It works
// without the server's web address. Image backups are not in the answer.
struct Find{U attributes,times[6],sizes[2],reserved[2];wchar_t name[260],shortName[14];U rest[4];};
struct Backup{I time,size;bool full;int id;};
static Backup backups[250];
static int backupCount;
static Listing listing;
static bool hasTokens;
static U askedAt;
static char args[44000];
void readTokens(){
 wchar_t path[700]={};append(path,base);append(path,L"\\tokens\\");int root=len(path);append(path,L"*");
 add(args,"&tokens=");int start=8,n=start;hasTokens=false;
 static Find f;H h=FindFirstFileW(path,&f);if(h==(H)-1)return;
 do{
 if(f.attributes&16)continue;
 path[root]=0;append(path,f.name);
 H t=CreateFileW(path,0x80000000,1,nullptr,3,128,nullptr);if(t==(H)-1)continue; // another account's
 if(n>start)args[n++]=';';
 U got=0;
 if(n+1024<16000&&ReadFile(t,args+n,1023,&got,nullptr)&&got)n+=got;
 else if(n>start)n--;
 args[n]=0;CloseHandle(t);
 }while(FindNextFileW(h,&f));
 FindClose(h);hasTokens=n>start;
}
void loadBackups(){
 clear(args,sizeof args);readTokens();
 if(!hasTokens){listing=NotAsked;backupCount=0;clear(args,sizeof args);return;}
 bool answered=request("GET FILE BACKUPS TOKENS",false,args,15000);clear(args,sizeof args);
 askedAt=GetTickCount();
 if(!answered){listing=Failed;return;}
 // "0" and a list; "1": no channel; "2": the client has no key yet; "3": the server refused or has nothing to show.
 listing=*response=='0'&&skip(response+1)?Listed:*response=='2'||*response=='3'?NoAccess:Failed;
 if(listing==Failed)return;
 backupCount=0;
 if(listing==Listed)for(auto p=first(response+1);p&&backupCount<250;p=next(p)){
 Backup b{numeric(field(p,"backuptime")),numeric(field(p,"size_bytes")),numeric(field(p,"incremental"))==0,(int)numeric(field(p,"id"))};
 if(b.time>0&&b.time<32503680000LL)backups[backupCount++]=b;}
}
// This computer's whole history, from St0r over HTTPS. The installer leaves St0r's address and a token for exactly this
// list in server.ini, next to the program. Windows checks the certificate; redirects are not followed, so the token goes
// to that address only.
static Source source,fetched; // `fetched` and `answer` belong to the fetching thread until it has ended
static U historyAt;
static wchar_t clientName[256]; // this computer's name in St0r
// Opens one of St0r's pages in the browser, where it asks for an account. `page` is added as it is.
bool st0rAddress(wchar_t*url,int size){
 wchar_t ini[1100],host[260];U n=GetModuleFileNameW(nullptr,ini,1024);if(!n||n>=1024)return false;
 while(n&&ini[n-1]!='\\')n--;
 ini[n]=0;append(ini,L"server.ini");
 GetPrivateProfileStringW(L"Server",L"Host",L"",host,260,ini);U port=GetPrivateProfileIntW(L"Server",L"Port",443,ini);
 if(!*host||!port||port>65535||size<400)return false;
 for(W c=host;*c;c++)if(!((*c>='a'&&*c<='z')||(*c>='A'&&*c<='Z')||(*c>='0'&&*c<='9')||*c=='.'||*c=='-'))return false;
 *url=0;append(url,L"https://");append(url,host);if(port!=443){append(url,L":");number(url,port);}
 return true;
}
bool openSt0r(W page,int backup=0){ // page: after this computer's own address in St0r; null: the restore guide
 wchar_t url[1400];char name[900]={};if(!st0rAddress(url,1400))return false;
 if(page){if(!*clientName||!escape(name,900,clientName))return false;
 append(url,L"/clients/");int k=len(url);for(int i=0;name[i];i++)url[k++]=name[i];
 url[k]=0;append(url,page);if(backup)number(url,backup);}
 else append(url,L"/bare-metal-restore");
 return ShellExecuteW(win,L"open",url,nullptr,nullptr,1)>32;
}
static bool historyAsked,historyNow; // historyNow: the Refresh button
static H fetching;
static Backup lastFile,lastImage;
static struct{I time,size;int id;Job state;bool image,restore,full;wchar_t volume[8];}jobs[250];
static int jobCount;
static char answer[131073];
Source fetchHistory(){
 static wchar_t ini[1100],host[260],token[120],header[200];
 U n=GetModuleFileNameW(nullptr,ini,1024);if(!n||n>=1024)return NotSetUp;
 while(n&&ini[n-1]!='\\')n--;
 ini[n]=0;append(ini,L"server.ini");
 GetPrivateProfileStringW(L"Server",L"Host",L"",host,260,ini);GetPrivateProfileStringW(L"Server",L"Token",L"",token,120,ini);
 U port=GetPrivateProfileIntW(L"Server",L"Port",443,ini);
 if(!*host||!*token||!port||port>65535)return NotSetUp;
 header[0]=0;append(header,L"Authorization: Bearer ");append(header,token);
 Source result=NotReached;U got=0,total=0,status=0,size=4,never=0;
 // 4: the proxy settings of Windows, from 8.1; 0: of WinHTTP, before.
 H session=WinHttpOpen(L"St0r-Desktop",4,nullptr,nullptr,0);if(!session)session=WinHttpOpen(L"St0r-Desktop",0,nullptr,nullptr,0);
 H link=session?WinHttpConnect(session,host,(unsigned short)port,0):nullptr;
 H call=link?WinHttpOpenRequest(link,L"GET",L"/api/endpoint-history",nullptr,nullptr,nullptr,0x800000):nullptr; // HTTPS
 if(call&&WinHttpSetTimeouts(call,5000,5000,5000,10000)&&WinHttpSetOption(call,88,&never,4)){
 if(!WinHttpSendRequest(call,header,0xffffffff,nullptr,0,0,0)||!WinHttpReceiveResponse(call,nullptr)){if(GetLastError()==12175)result=Untrusted;}
 else if(!WinHttpQueryHeaders(call,19|0x20000000,nullptr,&status,&size,nullptr)||status!=200)result=status==401?NotAccepted:BadAnswer;
 else{
 while(total<sizeof answer-1&&WinHttpReadData(call,answer+total,sizeof answer-1-total,&got)&&got)total+=got;
 answer[total]=0;
 result=total<sizeof answer-1&&skip(answer)&&numeric(field(answer,"version"))==1?FromSt0r:BadAnswer;
 }
 }
 if(call)WinHttpCloseHandle(call);
 if(link)WinHttpCloseHandle(link);
 if(session)WinHttpCloseHandle(session);
 clear(header,sizeof header);clear(token,sizeof token);
 return result;
}
U fetchThread(H){fetched=fetchHistory();return 0;}
// Asks in the background, because a server that does not answer takes seconds and the rest of the app must not wait.
void loadHistory(bool due){
 if(!fetching){
 if(!due)return;
 historyAsked=true;historyNow=false;fetching=CreateThread(nullptr,0,fetchThread,nullptr,0,nullptr);if(!fetching)return;
 }
 if(WaitForSingleObject(fetching,1000))return; // the next refresh looks again
 CloseHandle(fetching);fetching=nullptr;source=fetched;historyAt=GetTickCount();
 if(source!=FromSt0r)return; // what was read before stays
 jobCount=0;lastFile=lastImage=Backup{};decode(clientName,256,field(answer,"name"));
 for(auto p=first(field(answer,"jobs"));p&&jobCount<250;p=next(p)){
 auto&j=jobs[jobCount];auto kind=field(p,"kind"),state=field(p,"state"),full=field(p,"full");
 j.time=numeric(field(p,"time"));j.size=numeric(field(p,"size"));I id=numeric(field(p,"id"));j.id=id>0&&id<2147483647?(int)id:0;if(j.time<=0||j.time>=32503680000LL||!kind||!state)continue;
 j.image=starts(kind,"\"image\"");j.restore=starts(kind,"\"restore\"");j.full=full&&*full=='t';j.state=jobState(j.restore,state);
 decode(j.volume,8,field(p,"volume"));
 if(!j.restore&&j.state!=Broken){Backup&b=j.image?lastImage:lastFile;if(!b.time)b.time=j.time;}
 jobCount++;}
}
// An opened file backup: its files as this Windows account may see them, and restoring from it. UrBackup's server checks
// the account's access tokens for both, and its client writes the files. `opened` is the backup's id for
// this account, `openedRemote` its id in St0r.
static int opened,openedRemote,requestedOpened,restoring; // restoring: UrBackup's number for the restore started here
static wchar_t openedPath[1100],requestedPath[1100],openedTitle[256],chosen[1100],copyTarget[700],restorePath[1100];
static int restoreBackup;static bool restoreFile;
bool pathArgs(const wchar_t*path,int id){
 clear(args,sizeof args);readTokens();
 if(!hasTokens)return false;
 add(args,"&backupid=");int k=0,divisor=1;while(args[k])k++;
 while(id/divisor>=10)divisor*=10;
 while(divisor){args[k++]=48+id/divisor%10;divisor/=10;}
 add(args,"&path=");return escape(args,30000,path);
}
void browse(Data&d){
 d.browse=requestedOpened;append(d.path,requestedPath);
 const Data&old=*live; // unchanged while this thread runs
 if(!historyNow&&old.ok&&old.kind==2&&old.browse==d.browse&&!old.error&&old.rows&&!lstrcmpW(old.path,d.path)){
 d.rows=old.rows;d.more=old.more;for(int i=0;i<d.rows;i++){append(d.lines[i],old.lines[i]);d.sizes[i]=old.sizes[i];d.dirs[i]=old.dirs[i];}
 return;
 }
 if(d.link!=Ready){d.error=linkHint(d.link);return;}
 bool sent=pathArgs(requestedPath,requestedOpened)&&request("GET FILE LIST TOKENS",false,args,30000);clear(args,sizeof args);
 if(!sent){d.error=L"The server did not send this folder. It may hold too many files to list here.";return;}
 if(*response!='0'||!skip(response+1)){d.error=L"This Windows account has no access to this folder of the backup.";return;}
 for(int files=0;files<2;files++)for(auto p=first(response+1);p;p=next(p)){ // folders first
 auto dir=field(p,"dir");if((dir&&*dir=='t')==(files==1))continue;
 if(d.rows==2000){d.more=true;break;}
 decode(d.lines[d.rows],256,field(p,"name"));if(!*d.lines[d.rows])continue;
 d.dirs[d.rows]=!files;d.sizes[d.rows++]=files?numeric(field(p,"size")):-1;}
 // UrBackup leaves out what this account may not open, without saying so.
 if(!d.rows)d.error=*requestedPath?L"Nothing here that this Windows account may open.":L"Nothing in this backup is open to this Windows account. Usually the next one is.";
}
// UrBackup makes the folders for a restored folder, but not for a single file in a new place. Where the file was: the path
// of its backup folder, which is the first part of its path in the backup, and the rest below that.
bool makeFolders(){
 static wchar_t name[256],share[256],dir[2000];share[0]=dir[0]=0;
 W p=restorePath+1,rest=p;while(*rest&&*rest!='/')rest++;
 if(rest-p>255||!*rest||!request("GET BACKUP DIRS"))return false;
 for(int i=0;p+i<rest;i++){share[i]=p[i];share[i+1]=0;}
 for(auto q=first(field(response,"dirs"));q&&!*dir;q=next(q)){
 auto v=field(q,"virtual_client");if(v&&*v!='n')continue;
 decode(name,256,field(q,"name"));if(!lstrcmpW(name,share))decode(dir,700,field(q,"path"));}
 if(!*dir||dir[1]!=':')return false;
 static wchar_t to[2400];to[0]=0;append(to,L"\\\\?\\");append(to,copyTarget);int from=len(to);append(to,L"\\");
 int k=len(to);to[k++]=dir[0];to[k]=0;append(to,dir+2);append(to,rest);
 int last=from;for(int i=from;to[i];i++){if(to[i]=='/')to[i]='\\';if(to[i]=='\\')last=i;}
 to[last]=0; // without the file's own name
 for(int i=from+1;i<=last;i++)if(to[i]=='\\'||!to[i]){wchar_t c=to[i];to[i]=0;if(to[i-1]!='\\')CreateDirectoryW(to,nullptr);to[i]=c;}
 U f=GetFileAttributesW(to);return f!=0xffffffff&&(f&16);
}
void restore(Data&d,bool copy){
 if(d.caps&8192||d.link!=Ready){d.result=L"Files cannot be restored at the moment.";return;}
 if(copy&&restoreFile&&!makeFolders()){RemoveDirectoryW(copyTarget);d.result=L"This single file cannot be copied. Open its folder and restore that instead.";return;}
 if(!pathArgs(restorePath,restoreBackup)){clear(args,sizeof args);d.result=L"This name is too long to restore from here. Use St0r's web interface.";return;}
 // A copy goes below one new folder, with the original folders inside it. UrBackup moves paths by their beginning: each
// drive in both spellings, network paths, and last anything else (an empty beginning always matches), so that no file of
// a copy can end up in its original place. The flag makes UrBackup refuse to overwrite files as well.
 if(copy)for(int i=0;i<54;i++){
 wchar_t from[4]={},to[710]={};append(to,copyTarget);append(to,L"\\");
 if(i<52){from[0]=wchar_t(i<26?65+i:71+i);from[1]=':';from[2]='\\';int k=len(to);to[k]=from[0];to[k+1]='\\';}
 else{if(i==52)append(from,L"\\\\");append(to,L"Other\\");}
 char number[3]={char(i<10?48+i:48+i/10),char(i<10?0:48+i%10),0};
 add(args,"&map_path_source");add(args,number);add(args,"=");bool fits=escape(args,42000,from);
 add(args,"&map_path_target");add(args,number);add(args,"=");
 if(!fits||!escape(args,42000,to)){clear(args,sizeof args);d.result=L"This name is too long to restore from here. Use St0r's web interface.";return;}}
 if(copy)add(args,"&restore_flags=1");
 add(args,"&clean_other=0&ignore_other_fs=1");
 bool sent=request("DOWNLOAD FILES TOKENS",false,args,30000);clear(args,sizeof args);
 if(!sent){d.result=L"Result unknown. Check the current activity before you try again.";return;}
 auto ok=*response=='0'?field(response+1,"ok"):nullptr;
 if(!ok||*ok!='t'){d.result=L"The server did not start the restore. This account may not have access to it.";return;}
 I id=numeric(field(response+1,"process_id"));restoring=id>0&&id<2147483647?(int)id:0;
 d.result=copy?L"Restore started. The files go to a new folder in Documents.":L"Restore started. The files go back to where they were.";
}
U worker(H){
 Data&d=*pending;clear(&d,sizeof d);d.caps=-1;d.percent=-1;d.kind=requestedPage;d.logid=requestedLog;
 d.error=L"Cannot verify the local UrBackup connection.";
 if(!request("STATUS DETAIL")){d.error=why;return 0;}
 d.error=L"The UrBackup service sent an answer this app does not understand.";if(!skip(response))return 0;
 I bits=numeric(field(response,"capability_bits"));if(bits<0||bits>2147483647)return 0;
 d.caps=(int)bits;d.ok=true;d.error=nullptr;
 // Without this channel UrBackup starts nothing from here and reports every backup as not permitted.
 const char*server=first(field(response,"servers"));decode(d.server,160,field(server,"name"));
 auto net=field(response,"internet_connected");d.link=linkState(server,net&&*net=='t',field(response,"internet_status"));
 if(!d.server[0])append(d.server,serverText(d.link));
 I last=numeric(field(response,"last_backup_time"));
 for(auto p=first(field(response,"running_processes"));p;p=next(p)){
 if(!d.active){auto a=field(p,"action");if(a&&*a=='"')for(int i=0;i<31&&a[i+1]&&a[i+1]!='"';i++)d.action[i]=a[i+1];d.percent=numeric(field(p,"percent_done"));
 d.total=numeric(field(p,"total_bytes"));d.done=numeric(field(p,"done_bytes"));d.eta=rounded(field(p,"eta_ms"));
 I perMs=rounded(field(p,"speed_bpms"));d.speed=perMs>0?perMs*1000:0;decode(d.detail,256,field(p,"details"));}
 ++d.active;}
 if(restoring)for(auto p=first(field(response,"finished_processes"));p;p=next(p))if(numeric(field(p,"process_id"))==restoring){
 auto good=field(p,"success");d.result=good&&*good=='t'?L"The restore has finished.":L"The restore did not finish completely. Its log is in St0r's web interface.";restoring=0;break;}
 if(command>=20&&command<=25){
 if(!permitted(d.caps,command)||(command>=24&&!d.active))d.result=L"Action currently unavailable.";
 else if(!request(operation(command)))d.result=L"Result unknown. Check status before retrying.";
 else d.result=equal(response,"OK")?L"Request accepted by UrBackup.":equal(response,"RUNNING")?L"Already running.":equal(response,"NO SERVER")?d.link==Waiting||d.link==Ready?L"The server is not ready yet. Try again shortly.":L"No server connected.":L"Request not accepted.";
 }
 // The client notes when the server last reported a finished file backup, and starts without that after an installation.
 // The server's list covers that. Ask at most once a minute, and again when a backup has finished.
 static I seen;static bool was;
 // St0r is asked every 5 minutes, every minute while that fails, and when a backup has finished.
 static I known;static bool ran;
 static bool listNow;listNow|=historyNow; // Refresh asks for the client's own list as well
 bool due=!historyAsked||historyNow||(ran&&!d.active)||last!=known||GetTickCount()-historyAt>(source==FromSt0r?300000u:60000u);
 if(!fetching&&due)known=last;
 ran=d.active||(ran&&fetching);
 loadHistory(due);
 d.source=source;
 if((d.kind==0||d.kind==2)&&d.link==Ready&&(listing==NotAsked||listNow||(was&&!d.active)||last!=seen||GetTickCount()-askedAt>60000)){loadBackups();seen=last;was=listNow=false;}
 if(d.active)was=true; // ask again once it has finished
 if(command==50||command==51)restore(d,command==51);
 if(d.kind==2&&requestedOpened){browse(d);clear(response,sizeof response);return 0;}
 if(lastFile.time>last)last=lastFile.time;
 if(backupCount&&backups[0].time>last)last=backups[0].time;
 if(last>0&&last<32503680000LL){I now;GetSystemTimeAsFileTime(&now);ago(d.last,now/10000000LL-11644473600LL-last);date(d.when,last);}
 else if(source==FromSt0r)append(d.last,L"None yet");
 else if(d.link!=Ready){append(d.last,L"Not known yet");append(d.when,L"Shown once the server is connected");}
 else{append(d.last,L"None since installation");append(d.when,L"Earlier backups are listed in St0r");}
 if(lastImage.time&&d.kind==0){I now;GetSystemTimeAsFileTime(&now);append(d.when,*d.when?L"    Image: ":L"Image: ");ago(d.when,now/10000000LL-11644473600LL-lastImage.time);}
 if(d.kind==2&&jobCount){
 for(;d.rows<jobCount;d.rows++){auto&j=jobs[d.rows];wchar_t*t=d.lines[d.rows];d.ids[d.rows]=j.state;
 d.remote[d.rows]=j.image?-j.id:j.id;if(!j.image&&!j.restore&&j.id)for(int i=0;i<backupCount;i++)if(backups[i].time==j.time)d.local[d.rows]=backups[i].id;
 date(t,j.time);append(t,L"      ");append(t,kindText(j.image,j.restore,j.full));
 if(*j.volume){append(t,L" ");append(t,j.volume);}
 if(j.size>=0){append(t,L"      ");size(t,j.size);}}
 }else if(d.kind==2){
 for(;d.rows<backupCount;d.rows++){Backup&b=backups[d.rows];wchar_t*t=d.lines[d.rows];d.local[d.rows]=b.id>0?b.id:0;date(t,b.time);append(t,b.full?L"      Full      ":L"      Incremental      ");if(b.size>=0)size(t,b.size);}
 if(!d.rows)d.error=listingText(listing,d.link,hasTokens||d.link!=Ready);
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
