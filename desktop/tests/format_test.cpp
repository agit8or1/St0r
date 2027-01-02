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
 check(activity("RESTORE_IMAGE"),"Restoring image");check(activity("RESTORE_FILES"),"Restoring files");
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
 // What a running operation tells: amounts, speed and time left, without the parts UrBackup does not know.
 struct{int percent;I done,total,speed,eta;const char*want;}running[]={
  {42,13207024435LL,28991029248LL,36909875,360000,"12 GB of 27 GB      35 MB/s      about 6 min left"},
  {-1,-1,-1,0,0,""},{10,-1,-1,512000,0,"500 KB/s"},{99,5<<20,4<<20,0,20000,"4 MB of 4 MB      less than a minute left"},
  {5,0,1LL<<40,1048576,7500000,"0 KB of 1 TB      1 MB/s      about 2 h 5 min left"},{100,1<<20,1<<20,0,5000,"1 MB of 1 MB"},{50,-1,-1,0,7200000,"about 2 h left"}};
 for(auto&r:running){wchar_t d[300]={};progress(d,r.percent,r.done,r.total,r.speed,r.eta);check(d,r.want);}
 struct{const char*text;I want;}numbers[]={{"1234.56,",1234},{"1.2345e+04}",12345},{"1e3",1000},{"0.5",0},{"15e-1",1},{"0",0},{"36909",36909},{"-1",-1},{"null",-1},{"1e99",-1},{"12345678901234567890",-1}};
 for(auto&n:numbers)if(rounded(n.text)!=n.want){printf("FAILED: %s is %lld\n",n.text,rounded(n.text));failed=1;}
 if(rounded(nullptr)!=-1){puts("FAILED: no number");failed=1;}
 // Names with any character, in UrBackup's commands and in addresses; never cut short.
 {char e[200]={};if(!escape(e,200,L"/a b&c=\u00e9\u20ac\U0001F600.txt")||!equal(e,"%2Fa%20b%26c%3D%C3%A9%E2%82%AC%F0%9F%98%80.txt")){printf("FAILED: escape gives %s\n",e);failed=1;}
 char t[8]="x=";if(escape(t,8,L"abcdef")||!equal(t,"x=abc")){printf("FAILED: full buffer gives %s\n",t);failed=1;}}
 const I minute=60,hour=3600,day=86400;
 time(-500,"less than a minute ago");time(29,"less than a minute ago");time(30,"1 minute ago");time(89,"1 minute ago");time(90,"2 minutes ago");
 time(44*minute,"44 minutes ago");time(45*minute,"about 1 hour ago");time(89*minute,"about 1 hour ago");time(90*minute,"about 2 hours ago");
 time(3*hour,"about 3 hours ago");time(24*hour-60,"about 24 hours ago");time(day,"1 day ago");time(42*hour-60,"1 day ago");time(42*hour,"2 days ago");
 time(12*day,"12 days ago");time(30*day,"about 1 month ago");time(50*day,"about 2 months ago");time(90*day,"3 months ago");time(400*day,"over a year ago");
 if(!failed)puts("format: all checks passed");
 return failed;
}
