#pragma once
#include <QJsonObject>
#include <QString>
#include <functional>

namespace folio {
// A provider receives only the explicitly selected input. No filesystem or UI dependency.
struct Capabilities {
    bool formulaOcr=false;
    bool byok=false;
    bool assistant=false;
    bool retrieval=false;
    bool writeSuggestions=false;
    bool deepLinkage=false;
    bool cloudSync=false;
    bool account=false;
};

struct Provider {
    virtual ~Provider()=default;
    using Reply=std::function<void(QJsonObject)>;
    virtual QString edition() const { return QStringLiteral("community"); }
    virtual Capabilities capabilities() const { return {}; }
    virtual QString slotUrl(const QString &slotName) const { Q_UNUSED(slotName); return {}; }
    virtual void request(QString operation, QJsonObject selection, Reply reply)=0;
    virtual void cancel()=0;
};
}
