#pragma once
#include <QJsonObject>
#include <functional>

namespace folio {
// A provider receives only the explicitly selected input. No filesystem or UI dependency.
struct Capabilities {
    bool formulaOcr=false;
    bool assistant=false;
    bool retrieval=false;
    bool writeSuggestions=false;
};
struct Provider {
    virtual ~Provider()=default;
    using Reply=std::function<void(QJsonObject)>;
    virtual void request(QString operation, QJsonObject selection, Reply reply)=0;
    virtual void cancel()=0;
};
}
