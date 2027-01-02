// Wording shared with St0r's web interface. Pure functions, tested in desktop/tests/format_test.cpp.
// UrBackup's local service names activities by code (ClientConnector::actionToStr); the web interface spells them out.
W activity(const char*code){
 static const struct{const char*code;W text;}names[]={
 {"INCR",L"Incremental file backup"},{"FULL",L"Full file backup"},{"INCRI",L"Incremental image backup"},{"FULLI",L"Full image backup"},
 {"R_INCR",L"Resumed incremental file backup"},{"R_FULL",L"Resumed full file backup"},
 {"RESTORE_IMAGE",L"Restoring image"},{"RESTORE_FILES",L"Restoring files"}};
 for(auto&n:names)if(equal(code,n.code))return n.text;
 return L"Operation in progress";
}
// How far the connection to the backup server is. After every start UrBackup waits 3 minutes for a server on the local
// network before it connects over the internet, and it opens the command channel some time after that. Backups are
// started and listed only through that channel. "internet_connected" stays true when the server refuses the login, so the
// status text (a JSON string, or null) decides. Without internet settings a server on the local network connects by
// itself and UrBackup reports "no_server" until then.
enum Link{Offline,Starting,Unreachable,NoServer,Refused,Waiting,Ready};
bool starts(const char*s,const char*t){while(*t&&*s==*t){s++;t++;}return !*t;}
Link linkState(bool channel,bool connected,const char*status){
 if(channel)return Ready;
 if(!status)return Offline;
 if(starts(status,"\"error:Authentication failure"))return Refused;
 if(starts(status,"\"wait_local\"")||starts(status,"\"initializing\""))return Starting;
 if(starts(status,"\"connecting_failed\""))return Unreachable;
 if(starts(status,"\"no_server\""))return NoServer;
 if(starts(status,"\"connected_local\""))return Waiting; // a server on the local network has been in contact
 return connected&&starts(status,"\"connected\"")?Waiting:Offline;
}
W serverText(Link l){return l==Ready?L"Connected":l==Waiting?L"Connected, getting ready":l==Starting?L"Connecting...":l==Unreachable?L"Cannot be reached":l==NoServer?L"No server found":l==Refused?L"Connection refused":L"Not connected";}
W blockedText(Link l){return l==Ready?L"Turned off by the server":l==Waiting?L"Getting ready":l==Starting?L"Connecting...":l==Refused?L"Refused by the server":l==Unreachable?L"Server cannot be reached":L"No server connected";}
W linkHint(Link l){
 return l==Waiting?L"Connected to the server. Backups can be started here once it is ready, usually within a few minutes."
  :l==Starting?L"UrBackup has just started. It connects to its server about 3 minutes after every start."
  :l==Unreachable?L"The backup server does not answer. Check the internet connection; UrBackup tries again every 5 minutes."
  :l==NoServer?L"No backup server has contacted this computer, and none is set for connecting over the internet."
  :l==Refused?L"The server does not accept this computer. Install the client again with a new download from St0r."
  :L"Not connected to the server at the moment. UrBackup keeps trying.";
}
// What became of asking the server for this computer's file backups (the first character of UrBackup's answer).
enum Listing{NotAsked,Listed,NoAccess,Failed};
// UrBackup gives each installation new access rights, so a reinstalled client cannot open the backups made before.
W listingText(Listing s,Link l,bool tokens){
 if(l!=Ready)return l==Starting||l==Waiting?L"Backups are listed here once the server is connected.":linkHint(l);
 if(!tokens)return L"This Windows account has no access to backups yet. It gets access with the next file backup.";
 return s==Listed?L"No file backups yet."
  :s==NoAccess?L"No backups this account can open. After a new installation, only backups made since then are listed."
  :s==Failed?L"The server did not send the list. Refresh to try again.":L"Loading...";
}
void size(wchar_t*d,I bytes){
 static const W units[]={L" MB",L" GB",L" TB"};
 if(bytes<1048576){append(d,L"less than 1 MB");return;}
 int u=0;I tenths=bytes*10/1048576;while(tenths>=10240&&u<2){tenths/=1024;u++;}
 number(d,tenths/10);if(tenths<100&&tenths%10){append(d,L".");number(d,tenths%10);}
 append(d,units[u]);
}
// What is known of a running operation: "42%     12.3 GB of 27 GB     35.2 MB/s     about 6 minutes left". UrBackup reports
// no percentage while it looks for changes, and no speed or amounts for some steps; those parts are left out.
void amount(wchar_t*d,I bytes){if(bytes<1048576){number(d,(bytes+1023)/1024);append(d,L" KB");}else size(d,bytes);}
void timeLeft(wchar_t*d,I ms){
 I m=(ms+30000)/60000;
 if(m<1){append(d,L"less than a minute left");return;}
 append(d,L"about ");if(m>=60){number(d,m/60);append(d,L" h ");m%=60;if(!m){append(d,L"left");return;}}
 number(d,m);append(d,L" min left");
}
void progress(wchar_t*d,int percent,I done,I total,I perSecond,I etaMs){
 if(total>0&&done>=0){amount(d,done<total?done:total);append(d,L" of ");amount(d,total);}
 if(perSecond>0){if(*d)append(d,L"      ");amount(d,perSecond);append(d,L"/s");}
 if(etaMs>0&&percent<100){if(*d)append(d,L"      ");timeLeft(d,etaMs);}
}
// A number in UrBackup's JSON that may have a fraction or an exponent, as a whole number ("1234.5", "1.2e+06").
I rounded(const char*p){
 if(!p||*p<'0'||*p>'9')return -1;
 I v=0;int after=0,e=0;bool dot=false;
 for(;(*p>='0'&&*p<='9')||(*p=='.'&&!dot);p++){if(*p=='.'){dot=true;continue;}if(v<100000000000000LL){v=v*10+*p-48;after+=dot;}else if(!dot)return -1;}
 if(*p=='e'||*p=='E'){p++;bool minus=*p=='-';if(*p=='-'||*p=='+')p++;while(*p>='0'&&*p<='9'&&e<100)e=e*10+*p++-48;if(minus)e=-e;}
 for(e-=after;e<0&&v;e++)v/=10;
 for(;e>0;e--){if(v>100000000000000LL)return -1;v*=10;}
 return v;
}
// Percent-encoded UTF-8, for UrBackup's commands and St0r's addresses. False when it does not fit.
bool escape(char*d,int size,W s){
 static const char hex[]="0123456789ABCDEF";int n=0;while(d[n])n++;
 for(;*s;s++){
 unsigned c=*s;if(c>=0xd800&&c<0xdc00&&s[1]>=0xdc00&&s[1]<0xe000)c=0x10000+((c-0xd800)<<10)+(*++s-0xdc00);
 unsigned char b[4];int k=0;
 if(c<128)b[k++]=c;else if(c<0x800){b[k++]=0xc0|c>>6;b[k++]=0x80|(c&63);}
 else if(c<0x10000){b[k++]=0xe0|c>>12;b[k++]=0x80|(c>>6&63);b[k++]=0x80|(c&63);}
 else{b[k++]=0xf0|c>>18;b[k++]=0x80|(c>>12&63);b[k++]=0x80|(c>>6&63);b[k++]=0x80|(c&63);}
 for(int i=0;i<k;i++){unsigned char x=b[i];
 if(n+4>size){d[n]=0;return false;}
 if((x>='a'&&x<='z')||(x>='A'&&x<='Z')||(x>='0'&&x<='9')||x=='-'||x=='_'||x=='.')d[n++]=x;else{d[n++]='%';d[n++]=hex[x>>4];d[n++]=hex[x&15];}}
 }
 d[n]=0;return true;
}
// How long ago, in the web interface's words and with its rounding.
void ago(wchar_t*d,I seconds){
 I m=seconds<0?0:(seconds+30)/60;
 if(m<1){append(d,L"less than a minute ago");return;}
 bool about=m>=45&&m<1440;I n=m;W unit=L" minute";
 if(m>=525600){append(d,L"over a year ago");return;}
 if(m>=43200){n=(m+21600)/43200;unit=L" month";about=m<86400;}
 else if(m>=1440){n=m<2520?1:(m+720)/1440;unit=L" day";}
 else if(m>=45){n=m<90?1:(m+30)/60;unit=L" hour";}
 if(about)append(d,L"about ");
 number(d,n);append(d,unit);append(d,n==1?L" ago":L"s ago");
}
// A job in the history from St0r (backend/src/services/endpointHistory.ts), in the web interface's words.
enum Job{Stored,WithErrors,Broken,CleanedUp,Restored};
Job jobState(bool restore,const char*state){ // `state` starts at the JSON string
 if(starts(state,"\"failed\""))return Broken;
 return restore?Restored:starts(state,"\"errors\"")?WithErrors:starts(state,"\"removed\"")?CleanedUp:Stored;
}
W jobText(Job j){return j==Stored?L"Stored":j==WithErrors?L"Stored, with errors":j==Broken?L"Failed":j==CleanedUp?L"Cleaned up":L"Done";}
W jobHelp(Job j){
 return j==Broken?L"This did not finish. Its log is in St0r's web interface, under this computer."
  :j==CleanedUp?L"This backup was made, and has been deleted from the server since: only as many backups are kept as the server is set to keep."
  :j==Restored?L"Files or a disk were restored to this computer."
  :j==WithErrors?L"This backup is on the server, but something in it could not be read. Its log is in St0r's web interface."
  :L"This backup is on the server.";
}
W kindText(bool image,bool restore,bool full){return restore?image?L"Image restore":L"File restore":image?full?L"Full image backup":L"Incremental image backup":full?L"Full file backup":L"Incremental file backup";}
// Whether the history could be read from St0r, and what to say if not.
enum Source{Asking,NotSetUp,FromSt0r,Untrusted,NotReached,NotAccepted,BadAnswer};
W sourceText(Source s){
 return s==Asking?L"Asking St0r for the full history..."
  :s==FromSt0r?L"All backups of this computer, from St0r"
  :s==NotSetUp?L"File backups since installation. For the full history, download this app from St0r again."
  :s==Untrusted?L"File backups since installation. Windows does not trust St0r's certificate."
  :s==NotReached?L"File backups since installation. St0r cannot be reached at the moment."
  :s==NotAccepted?L"File backups since installation. For the full history, download this app from St0r again."
  :L"File backups since installation. St0r did not send the full history.";
}
