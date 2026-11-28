// CodeNavi's small JSON transport implementation, written for this project.
// It executes only in the guest. The trusted checker independently validates output.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <deque>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <variant>
#include <vector>

template<class T = int> struct ListNode {
    T val; ListNode<T>* next;
    ListNode(T value = T{}, ListNode<T>* link = nullptr) : val(value), next(link) {}
};
template<class T = int> struct TreeNode {
    T val; TreeNode<T>* left; TreeNode<T>* right;
    TreeNode(T value = T{}, TreeNode<T>* l = nullptr, TreeNode<T>* r = nullptr) : val(value), left(l), right(r) {}
};

namespace cn {
struct Json {
    using Array = std::vector<Json>;
    using Object = std::map<std::string, Json>;
    std::variant<std::nullptr_t, bool, long long, double, std::string, Array, Object> value;
    Json() : value(nullptr) {}
    Json(std::nullptr_t) : value(nullptr) {}
    Json(bool v) : value(v) {}
    Json(int v) : value(static_cast<long long>(v)) {}
    Json(long long v) : value(v) {}
    Json(double v) : value(v) { if (!std::isfinite(v)) throw std::runtime_error("Non-finite number"); }
    Json(const char* v) : value(std::string(v)) {}
    Json(std::string v) : value(std::move(v)) {}
    Json(Array v) : value(std::move(v)) {}
    Json(Object v) : value(std::move(v)) {}
    bool nil() const { return std::holds_alternative<std::nullptr_t>(value); }
    const Array& array() const { return std::get<Array>(value); }
    const Object& object() const { return std::get<Object>(value); }
    const std::string& str() const { return std::get<std::string>(value); }
    long long integer() const { return std::get<long long>(value); }
    double number() const { return std::holds_alternative<long long>(value) ? double(integer()) : std::get<double>(value); }
    bool boolean() const { return std::get<bool>(value); }
    const Json& at(const std::string& key) const { return object().at(key); }
    const Json& at(size_t index) const { return array().at(index); }
};

inline void utf8(std::string& result, unsigned cp) {
    if (cp <= 0x7f) result.push_back(char(cp));
    else if (cp <= 0x7ff) { result.push_back(char(0xc0 | (cp >> 6))); result.push_back(char(0x80 | (cp & 63))); }
    else if (cp <= 0xffff) { result.push_back(char(0xe0 | (cp >> 12))); result.push_back(char(0x80 | ((cp >> 6) & 63))); result.push_back(char(0x80 | (cp & 63))); }
    else { result.push_back(char(0xf0 | (cp >> 18))); result.push_back(char(0x80 | ((cp >> 12) & 63))); result.push_back(char(0x80 | ((cp >> 6) & 63))); result.push_back(char(0x80 | (cp & 63))); }
}
class Parser {
    const std::string& text; size_t pos = 0; size_t count = 0;
    char take() { if (pos >= text.size()) throw std::runtime_error("Unexpected JSON end"); return text[pos++]; }
    void space() { while (pos < text.size() && (text[pos] == ' ' || text[pos] == '\n' || text[pos] == '\r' || text[pos] == '\t')) pos++; }
    unsigned hex() {
        unsigned result = 0;
        for (int i = 0; i < 4; i++) { char c = take(); unsigned v = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : 16; if (v == 16) throw std::runtime_error("Invalid Unicode escape"); result = result * 16 + v; }
        return result;
    }
    std::string string() {
        if (take() != '"') throw std::runtime_error("Expected string");
        std::string result;
        while (true) {
            char c = take(); if (c == '"') break;
            if (static_cast<unsigned char>(c) < 32) throw std::runtime_error("Unescaped control");
            if (c != '\\') result.push_back(c);
            else {
                char e = take();
                if (e == '"' || e == '\\' || e == '/') result.push_back(e);
                else if (e == 'b') result.push_back('\b'); else if (e == 'f') result.push_back('\f');
                else if (e == 'n') result.push_back('\n'); else if (e == 'r') result.push_back('\r'); else if (e == 't') result.push_back('\t');
                else if (e == 'u') {
                    unsigned cp = hex();
                    if (cp >= 0xd800 && cp <= 0xdbff) { if (take() != '\\' || take() != 'u') throw std::runtime_error("Invalid surrogate"); unsigned low = hex(); if (low < 0xdc00 || low > 0xdfff) throw std::runtime_error("Invalid surrogate"); cp = 0x10000 + ((cp - 0xd800) << 10) + low - 0xdc00; }
                    else if (cp >= 0xdc00 && cp <= 0xdfff) throw std::runtime_error("Invalid surrogate");
                    utf8(result, cp);
                } else throw std::runtime_error("Invalid escape");
            }
            if (result.size() > CN_MAX_STRING_BYTES) throw std::runtime_error("String limit");
        }
        return result;
    }
    Json read(int depth) {
        if (depth > CN_MAX_DEPTH || ++count > CN_MAX_ELEMENTS) throw std::runtime_error("Input complexity limit");
        space(); if (pos >= text.size()) throw std::runtime_error("Missing value");
        char c = text[pos];
        if (c == '"') return Json(string());
        if (c == '[') {
            pos++; Json::Array values; space(); if (pos < text.size() && text[pos] == ']') { pos++; return values; }
            while (true) { values.push_back(read(depth + 1)); space(); char end = take(); if (end == ']') return values; if (end != ',') throw std::runtime_error("Invalid array"); }
        }
        if (c == '{') {
            pos++; Json::Object values; space(); if (pos < text.size() && text[pos] == '}') { pos++; return values; }
            while (true) { space(); auto key = string(); space(); if (take() != ':' || values.count(key)) throw std::runtime_error("Invalid object"); values.emplace(key, read(depth + 1)); space(); char end = take(); if (end == '}') return values; if (end != ',') throw std::runtime_error("Invalid object"); }
        }
        for (auto word : {std::string("true"), std::string("false"), std::string("null")}) if (text.compare(pos, word.size(), word) == 0) { pos += word.size(); return word == "null" ? Json() : Json(word == "true"); }
        size_t start = pos;
        if (text[pos] == '-') pos++;
        while (pos < text.size() && ((text[pos] >= '0' && text[pos] <= '9') || text[pos] == '.' || text[pos] == 'e' || text[pos] == 'E' || text[pos] == '+' || text[pos] == '-')) pos++;
        auto token = text.substr(start, pos - start); if (token.empty()) throw std::runtime_error("Invalid number");
        if (token == "-0") return Json(-0.0);
        size_t used; Json number;
        if (token.find_first_of(".eE") == std::string::npos) { auto n = std::stoll(token, &used); number = Json(n); }
        else { auto n = std::stod(token, &used); number = Json(n); }
        if (used != token.size()) throw std::runtime_error("Invalid number");
        return number;
    }
public:
    explicit Parser(const std::string& input) : text(input) {}
    Json parse() { auto value = read(0); space(); if (pos != text.size()) throw std::runtime_error("Extra JSON"); return value; }
};
inline std::string quote(const std::string& text) {
    if (text.size() > CN_MAX_STRING_BYTES) throw std::runtime_error("String limit");
    std::ostringstream result; result << '"';
    for (unsigned char c : text) { if (c == '"' || c == '\\') result << '\\' << c; else if (c < 32) result << "\\u" << std::hex << std::setw(4) << std::setfill('0') << int(c) << std::dec; else result << c; }
    result << '"'; return result.str();
}
inline std::string dump(const Json& j, int depth = 0) {
    if (depth > CN_MAX_DEPTH) throw std::runtime_error("Output depth limit");
    std::string result;
    if (j.nil()) result = "null";
    else if (std::holds_alternative<bool>(j.value)) result = j.boolean() ? "true" : "false";
    else if (std::holds_alternative<long long>(j.value)) result = std::to_string(j.integer());
    else if (std::holds_alternative<double>(j.value)) { std::ostringstream s; s << std::setprecision(std::numeric_limits<double>::max_digits10) << j.number(); result = s.str(); }
    else if (std::holds_alternative<std::string>(j.value)) result = quote(j.str());
    else if (std::holds_alternative<Json::Array>(j.value)) { result = "["; for (const auto& v : j.array()) { if (result.size() > 1) result += ','; result += dump(v, depth + 1); if (result.size() > CN_MAX_BYTES) throw std::runtime_error("Output byte limit"); } result += ']'; }
    else { result = "{"; for (const auto& entry : j.object()) { if (result.size() > 1) result += ','; result += quote(entry.first) + ":" + dump(entry.second, depth + 1); if (result.size() > CN_MAX_BYTES) throw std::runtime_error("Output byte limit"); } result += '}'; }
    if (result.size() > CN_MAX_BYTES) throw std::runtime_error("Output byte limit");
    return result;
}
struct Budget { size_t count = 0; std::set<const void*> active; };
inline void touch(Budget& b, int depth) { if (++b.count > CN_MAX_ELEMENTS || depth > CN_MAX_DEPTH) throw std::runtime_error("Output complexity limit"); }
inline Json input() { std::string text; char c; while (std::cin.get(c)) { text.push_back(c); if (text.size() > CN_MAX_BYTES) throw std::runtime_error("Input byte limit"); } return Parser(text).parse(); }
inline void output(const Json& result) { auto data = dump(result); std::ofstream stream("result.json", std::ios::binary | std::ios::trunc); stream << data; if (!stream) throw std::runtime_error("Cannot write result"); }
}
