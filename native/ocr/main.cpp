#define ORT_API_MANUAL_INIT
#include <onnxruntime_cxx_api.h>
#include <QCoreApplication>
#include <QFile>
#include <QImage>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLibrary>
#include <algorithm>
#include <array>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

static QString decode(QString folder,const std::vector<int64_t> &ids){
    QFile f(folder+"/tokenizer.json");
    if(!f.open(QIODevice::ReadOnly))throw std::runtime_error("Missing tokenizer");
    auto vocab=QJsonDocument::fromJson(f.readAll()).object()["model"].toObject()["vocab"].toObject();
    QMap<int,QString> words;
    for(auto it=vocab.begin();it!=vocab.end();++it)words[it.value().toInt()]=it.key();
    // Reverse the byte-level BPE alphabet used by v0.7.0.
    std::array<char,512> table{};
    int offset=256;
    for(int i=0;i<256;++i){
        bool direct=(i>=33&&i<=126)||(i>=161&&i<=172)||i>=174;
        table[direct?i:offset++]=char(i);
    }
    QByteArray bytes;
    for(auto id:ids)if(id>4)for(QChar c:words[int(id)]){
        if(c.unicode()<table.size())bytes+=table[c.unicode()];
    }
    return QString::fromUtf8(bytes).simplified();
}
static QString recognize(const QString &folder,QImage input,void *provider=nullptr){
    if(input.isNull())throw std::runtime_error("Invalid PNG");
    // Keep the stored crop lossless. Trim excessive margins only for the model.
    auto gray=input.convertToFormat(QImage::Format_Grayscale8);
    int left=input.width(),top=input.height(),right=-1,bottom=-1;
    for(int y=0;y<gray.height();y++){
        auto row=gray.constScanLine(y);
        for(int x=0;x<gray.width();x++)if(row[x]<184){
            left=std::min(left,x);right=std::max(right,x);
            top=std::min(top,y);bottom=std::max(bottom,y);
        }
    }
    if(right-left<2||bottom-top<2)throw std::runtime_error("Empty selection");
    auto pad=std::max(10,(bottom-top)/10);
    auto area=QRect(QPoint(left,top),QPoint(right,bottom)).adjusted(-pad,-pad,pad,pad).intersected(input.rect());
    if(area.width()*double(area.height())<0.70*input.width()*input.height())input=input.copy(area);
    Ort::Env env(ORT_LOGGING_LEVEL_ERROR,"FolioOCR");
    Ort::SessionOptions options;
    if(provider){
        using AddDml=OrtStatus*(ORT_API_CALL *)(OrtSessionOptions*,int);
        options.DisableMemPattern();options.SetExecutionMode(ExecutionMode::ORT_SEQUENTIAL);
        Ort::ThrowOnError(reinterpret_cast<AddDml>(provider)(options,0));
    }
    options.SetIntraOpNumThreads(4);
    options.SetInterOpNumThreads(1);
    Ort::Session encoder(env,(folder+"/encoder_model.onnx").toStdWString().c_str(),options);
    Ort::Session decoder(env,(folder+"/decoder_model.onnx").toStdWString().c_str(),options);
    auto memory=Ort::MemoryInfo::CreateCpu(OrtArenaAllocator,OrtMemTypeDefault);
    constexpr int size=384;
    auto rgb=input.scaled(size,size,Qt::IgnoreAspectRatio,Qt::SmoothTransformation).convertToFormat(QImage::Format_RGB888);
    std::vector<float> pixels(3*size*size);
    for(int y=0;y<size;y++)for(int x=0;x<size;x++)for(int c=0;c<3;c++)
        pixels[(c*size+y)*size+x]=rgb.constScanLine(y)[x*3+c]/127.5f-1.f;
    int64_t dims[]={1,3,size,size};
    auto image=Ort::Value::CreateTensor<float>(memory,pixels.data(),pixels.size(),dims,4);
    const char *inputName="pixel_values";
    Ort::AllocatorWithDefaultOptions alloc;
    auto output=encoder.GetOutputNameAllocated(0,alloc);
    const char *outName=output.get();
    auto hidden=encoder.Run(Ort::RunOptions{nullptr},&inputName,&image,1,&outName,1);
    std::vector<int64_t> tokens{1};
    const char *names[]={"input_ids","encoder_hidden_states"},*logits="logits";
    Ort::Value feeds[]={Ort::Value(nullptr),std::move(hidden[0])};
    for(int step=0;step<512;step++){
        int64_t shape[]={1,int64_t(tokens.size())};
        feeds[0]=Ort::Value::CreateTensor<int64_t>(memory,tokens.data(),tokens.size(),shape,2);
        auto result=decoder.Run(Ort::RunOptions{nullptr},names,feeds,2,&logits,1);
        auto info=result[0].GetTensorTypeAndShapeInfo();
        auto end=result[0].GetTensorData<float>()+info.GetElementCount();
        auto last=end-info.GetShape().back();
        int64_t next=std::max_element(last,end)-last;
        if(next==2)return decode(folder,tokens);
        tokens.push_back(next);
    }
    throw std::runtime_error("Generation limit");
}
int main(int argc,char **argv){
    QCoreApplication app(argc,argv);
    const auto folder=app.applicationDirPath()+"/ocr";
#ifdef _WIN32
    _setmode(_fileno(stdin),_O_BINARY);
#endif
    try {
        const auto args=app.arguments();
        QLibrary dml(folder+"/dml/DirectML");
        bool accelerated=args.value(2)!="cpu"&&dml.load();
        QLibrary ort(folder+(accelerated?"/dml/onnxruntime":"/onnxruntime"));
        if(accelerated&&!ort.load()){accelerated=false;ort.setFileName(folder+"/onnxruntime");}
        auto get=reinterpret_cast<decltype(&OrtGetApiBase)>(ort.resolve("OrtGetApiBase"));
        if(!get||!get()->GetApi(ORT_API_VERSION))throw std::runtime_error("ONNX runtime unavailable");
        Ort::InitApi(get()->GetApi(ORT_API_VERSION));
        QFile input;
        input.open(stdin,QIODevice::ReadOnly);
        auto model=args.value(1,folder);auto png=QImage::fromData(input.readAll(),"PNG");
        QString latex;
        if(args.value(2)!="cpu"){
            auto provider=accelerated?ort.resolve("OrtSessionOptionsAppendExecutionProvider_DML"):nullptr;
            if(provider)try{latex=recognize(model,png,reinterpret_cast<void*>(provider));}catch(...){}
            if(latex.isEmpty()&&args.value(2)=="directml")fprintf(stderr,"DML unavailable");
        }
        fprintf(stderr,"backend=%s\n",latex.isEmpty()?"cpu":"directml");
        if(latex.isEmpty())latex=recognize(model,png);
        if(latex.isEmpty())return 2;
        auto bytes=latex.toUtf8();
        fwrite(bytes.constData(),1,bytes.size(),stdout);
        return 0;
    }catch(std::exception &e){fprintf(stderr,"%s\n",e.what());return 1;}
}
