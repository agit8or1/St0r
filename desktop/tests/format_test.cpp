// g++ -std=c++17 -fshort-wchar -Wall desktop/tests/format_test.cpp -o /tmp/format_test && /tmp/format_test
#include <cstdio>
using I=long long; using W=const wchar_t*;
static int len(W s){int i=0;while(s[i])++i;return i;}
static void append(wchar_t*d,W s){d+=len(d);while(*s)*d++=*s++;*d=0;}
static bool equal(const char*s,const char*t){while(*s&&*s==*t){s++;t++;}return *s==*t;}
static void number(wchar_t*d,I n){if(n>=10)number(d,n/10);int i=len(d);d[i]=48+n%10;d[i+1]=0;}
#include "../src/format.h"
static int failed;
static void check(W got,const char*want){
 char s[200]={};for(int i=0;got[i]&&i<199;i++)s[i]=char(got[i]);
 if(!equal(s,want)){printf("FAILED: got \"%s\", want \"%s\"\n",s,want);failed=1;}
}
static void time(I seconds,const char*want){wchar_t d[64]={};ago(d,seconds);check(d,want);}
static void bytes(I n,const char*want){wchar_t d[64]={};size(d,n);check(d,want);}
int main(){
 // The names St0r's web interface uses (getActionString in backend/src/services/urbackup.ts).
 check(activity("INCR"),"Incremental file backup");check(activity("FULL"),"Full file backup");
 check(activity("INCRI"),"Incremental image backup");check(activity("FULLI"),"Full image backup");
 check(activity("R_INCR"),"Resumed incremental file backup");check(activity("R_FULL"),"Resumed full file backup");
 check(activity("RESTORE_IMAGE"),"Restoring image");check(activity("RESTORE_FILES"),"Restoring file");
 check(activity(""),"Operation in progress");check(activity("SOMETHING_NEW"),"Operation in progress");
 // No channel yet is not "no server"; a refused login is not "connected" although UrBackup still says so.
 const char*ok="\"connected\",\"capability_bits\":1";const char*refused="\"error:Authentication failure: Unknown client\"";
 struct{bool channel,connected;const char*status;Link want;}links[]={
  {true,false,nullptr,Ready},{true,true,refused,Ready},{true,false,"\"wait_local\"",Ready},{false,true,ok,Waiting},{false,true,refused,Refused},
  {false,false,"\"wait_local\",\"x\":1",Starting},{false,false,"\"initializing\"",Starting},{false,false,"\"connecting_failed\"",Unreachable},
  {false,false,"\"no_server\"",NoServer},{false,false,"\"connected_local\"",Waiting},{false,false,ok,Offline},{false,true,nullptr,Offline},
  {false,true,"\"error:Temporary authentication failure: x\"",Offline}};
 for(auto&l:links)if(linkState(l.channel,l.connected,l.status)!=l.want){printf("FAILED: connection state for %s\n",l.status?l.status:"none");failed=1;}
 check(serverText(Waiting),"Connected, getting ready");check(blockedText(Waiting),"Getting ready");
 check(serverText(Starting),"Connecting...");check(serverText(Unreachable),"Cannot be reached");
 check(blockedText(Offline),"No server connected");check(blockedText(Ready),"Turned off by the server");
 check(listingText(Listed,Ready,true),"No file backups yet.");check(listingText(NotAsked,Ready,true),"Loading...");
 check(listingText(Listed,Starting,true),"Backups are listed here once the server is connected.");
 check(listingText(Listed,Unreachable,true),"The backup server does not answer. Check the internet connection; UrBackup tries again every 5 minutes.");
 bytes(0,"less than 1 MB");bytes(1048576,"1 MB");bytes(1276790276,"1.1 GB");bytes(24LL<<20,"24 MB");bytes(1023LL<<20,"1023 MB");bytes(3LL<<40,"3 TB");bytes(9000LL<<40,"9000 TB");
 if(jobState(false,"\"ok\"")!=Stored||jobState(false,"\"errors\"")!=WithErrors||jobState(false,"\"failed\"")!=Broken||jobState(false,"\"removed\"")!=CleanedUp||
  jobState(true,"\"ok\"")!=Restored||jobState(true,"\"failed\"")!=Broken){puts("FAILED: job state");failed=1;}
 check(kindText(false,false,true),"Full file backup");check(kindText(true,false,false),"Incremental image backup");check(kindText(true,true,true),"Image restore");
 check(jobText(WithErrors),"Stored, with errors");check(sourceText(FromSt0r),"All backups of this computer, from St0r");
 const I minute=60,hour=3600,day=86400;
 time(-500,"less than a minute ago");time(29,"less than a minute ago");time(30,"1 minute ago");time(89,"1 minute ago");time(90,"2 minutes ago");
 time(44*minute,"44 minutes ago");time(45*minute,"about 1 hour ago");time(89*minute,"about 1 hour ago");time(90*minute,"about 2 hours ago");
 time(3*hour,"about 3 hours ago");time(24*hour-60,"about 24 hours ago");time(day,"1 day ago");time(42*hour-60,"1 day ago");time(42*hour,"2 days ago");
 time(12*day,"12 days ago");time(30*day,"about 1 month ago");time(50*day,"about 2 months ago");time(90*day,"3 months ago");time(400*day,"over a year ago");
 if(!failed)puts("format: all checks passed");
 return failed;
}
