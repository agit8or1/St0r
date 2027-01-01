// Wording shared with St0r's web interface. Pure functions, tested in desktop/tests/format_test.cpp.
// UrBackup's local service names activities by code (ClientConnector::actionToStr); the web interface spells them out.
W activity(const char*code){
 static const struct{const char*code;W text;}names[]={
 {"INCR",L"Incremental file backup"},{"FULL",L"Full file backup"},{"INCRI",L"Incremental image backup"},{"FULLI",L"Full image backup"},
 {"R_INCR",L"Resumed incremental file backup"},{"R_FULL",L"Resumed full file backup"},
 {"RESTORE_IMAGE",L"Restoring image"},{"RESTORE_FILES",L"Restoring file"}};
 for(auto&n:names)if(equal(code,n.code))return n.text;
 return L"Operation in progress";
}
// How far the connection to the backup server is. UrBackup opens a command channel some time after connecting, and starts
// backups from here only through it. Its "internet_connected" stays true when the server refuses the login, so the
// status text (a JSON string, or null) decides.
enum Link{Offline,Refused,Waiting,Ready};
bool starts(const char*s,const char*t){while(*t&&*s==*t){s++;t++;}return !*t;}
Link linkState(bool channel,bool connected,const char*status){
 if(channel)return Ready;
 if(status&&starts(status,"\"error:Authentication failure"))return Refused;
 return connected&&status&&starts(status,"\"connected\"")?Waiting:Offline;
}
W serverText(Link l){return l==Ready?L"Connected":l==Waiting?L"Connected, getting ready":l==Refused?L"Connection refused":L"Not connected";}
W blockedText(Link l){return l==Ready?L"Turned off by the server":l==Waiting?L"Getting ready":l==Refused?L"Refused by the server":L"No server connected";}
W linkHint(Link l){
 return l==Waiting?L"Connected to the server. Backups can be started here once it is ready, usually within a few minutes."
  :l==Refused?L"The server does not accept this computer. Install the client again with a new download from St0r."
  :L"UrBackup connects to its server a few minutes after it starts. Backups can be started then.";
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
