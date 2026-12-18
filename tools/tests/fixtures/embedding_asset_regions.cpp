#include "asset_region.h"
#include "legacy_assets.h"
#include <cassert>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
namespace fs=std::filesystem;
int main(int argc, char** argv) {
    assert(argc == 2);
    for (long page : {4096, 16384}) {
        for (int offset : {0, 1, 4095, 4096, 8193, 16383, 16384, 16385}) {
            auto r=droy::bounds(offset, 19, offset+19, page);
            assert(r.aligned%page==0 && r.aligned+int64_t(r.delta)==offset && r.mapped==r.delta+19);
        }
    }
    auto bad=[](int64_t o, int64_t n, int64_t end, long pg) {
        try { droy::bounds(o,n,end,pg); } catch (const std::runtime_error&) { return true; } return false;
    };
    assert(bad(-1,1,9,4096) && bad(0,0,9,4096) && bad(8,2,9,4096));
    assert(bad(INT64_MAX-1,3,INT64_MAX,4096) && bad(0,1,1,0));
    auto root=fs::path(argv[1]);
    auto file=root/"fake-apk";
    {std::ofstream f(file); f << std::string(7353,'X') << "asset"; }
    droy::MappedAsset m;
    {droy::LocalFd fd(open(file.c_str(),O_RDONLY));
     m.open(fd.fd,7353,5,5);}
    fs::remove(file);
    assert(std::memcmp(m.data(),"asset",5)==0); // survives descriptor close and unlink
    auto models=root/"embedding-models";
    auto old=models/"c52028955be5a63c31953ab1217ae970f88304e0811017c888c371aa0d56ef25";
    auto unknown=old/"notes"; auto graph=old/"model.onnx"; auto pieces=old/"sentencepiece.bpe.model";
    auto sentinel=root/"synthetic-kept"; {std::ofstream f(sentinel);f<<"KEEP";}
    auto put=[](const fs::path& path, const char* text){std::ofstream f(path); f<<text;};
    auto check=[](int fd, bool){char b[4]; return read(fd,b,sizeof(b))==4 && !std::memcmp(b,"GOOD",4);};
    auto sweep=[&]{droy::reclaimLegacy(root.c_str(),4,4,check);};
    fs::create_directories(old); put(unknown,"KEEP"); put(graph,"GOOD"); put(pieces,"NOPE");
    sweep();assert(!fs::exists(graph) && fs::exists(pieces) && fs::exists(unknown));
    sweep(); fs::create_symlink(sentinel,graph); sweep(); assert(fs::is_symlink(graph) && fs::exists(sentinel));
    fs::remove(graph); put(graph,"GOOD");
    droy::reclaimLegacy(root.c_str(),4,4,[&](int fd,bool model){
        if (model) { fs::rename(graph,old/"old-object"); put(graph,"KEEP"); }
        return check(fd,model);
    }); assert(fs::exists(graph));
    fs::rename(models,root/"kept-dir"); fs::create_directory_symlink(root/"kept-dir",models);
    put(graph,"GOOD"); sweep(); assert(fs::exists(graph));
    fs::remove(models); fs::rename(root/"kept-dir",models);
    fs::rename(old,models/"other-fingerprint");fs::create_directory_symlink(models/"other-fingerprint",old);
    sweep(); assert(fs::exists(graph) && fs::exists(sentinel));
}
