import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;

class ListNode<T> {
    public T val; public ListNode<T> next;
    public ListNode(T value) { val = value; }
    public ListNode(T value, ListNode<T> link) { val = value; next = link; }
}
class TreeNode<T> {
    public T val; public TreeNode<T> left, right;
    public TreeNode(T value) { val = value; }
    public TreeNode(T value, TreeNode<T> l, TreeNode<T> r) { val = value; left = l; right = r; }
}

/** Guest-only codec. The external checker independently validates every result. */
final class CN {
    static int maxBytes = 1048576, maxDepth = 64, maxElements = 100000, maxStringBytes = 262144;
    static final class Parser {
        final String input; int pos, elements;
        Parser(String value) { input = value; }
        char take() { if (pos == input.length()) throw new IllegalArgumentException("Unexpected JSON end"); return input.charAt(pos++); }
        void space() { while (pos < input.length() && " \n\r\t".indexOf(input.charAt(pos)) >= 0) pos++; }
        String string() {
            if (take() != '"') throw new IllegalArgumentException("Expected string");
            StringBuilder result = new StringBuilder();
            while (true) {
                char c = take(); if (c == '"') break;
                if (c < 32) throw new IllegalArgumentException("Unescaped control");
                if (c != '\\') result.append(c);
                else {
                    char e = take();
                    switch (e) {
                        case '"': case '\\': case '/': result.append(e); break;
                        case 'b': result.append('\b'); break; case 'f': result.append('\f'); break;
                        case 'n': result.append('\n'); break; case 'r': result.append('\r'); break; case 't': result.append('\t'); break;
                        case 'u':
                            if (pos + 4 > input.length()) throw new IllegalArgumentException("Invalid Unicode escape");
                            result.append((char)Integer.parseInt(input.substring(pos, pos + 4), 16)); pos += 4; break;
                        default: throw new IllegalArgumentException("Invalid JSON escape");
                    }
                }
                if (result.length() > maxStringBytes) throw new IllegalArgumentException("String limit");
            }
            return result.toString();
        }
        Object read(int depth) {
            if (depth > maxDepth || ++elements > maxElements) throw new IllegalArgumentException("JSON complexity limit");
            space(); char c = input.charAt(pos);
            if (c == '"') return string();
            if (c == '[') {
                pos++; space(); List<Object> result = new ArrayList<>(); if (input.charAt(pos) == ']') { pos++; return result; }
                while (true) { result.add(read(depth + 1)); space(); char end = take(); if (end == ']') return result; if (end != ',') throw new IllegalArgumentException("Invalid JSON array"); }
            }
            if (c == '{') {
                pos++; space(); Map<String,Object> result = new LinkedHashMap<>(); if (input.charAt(pos) == '}') { pos++; return result; }
                while (true) { space(); String key = string(); space(); if (take() != ':' || result.containsKey(key)) throw new IllegalArgumentException("Invalid JSON object"); result.put(key, read(depth + 1)); space(); char end = take(); if (end == '}') return result; if (end != ',') throw new IllegalArgumentException("Invalid JSON object"); }
            }
            for (String literal : new String[]{"true", "false", "null"}) if (input.startsWith(literal, pos)) { pos += literal.length(); return literal.equals("null") ? null : Boolean.valueOf(literal); }
            int start = pos;
            while (pos < input.length() && "0123456789.-+eE".indexOf(input.charAt(pos)) >= 0) pos++;
            String number = input.substring(start, pos);
            if (number.equals("-0")) return Double.valueOf(-0.0);
            if (number.contains(".") || number.contains("e") || number.contains("E")) { double v = Double.parseDouble(number); if (!Double.isFinite(v)) throw new IllegalArgumentException("Non-finite number"); return Double.valueOf(v); }
            return Long.valueOf(number);
        }
        Object parse() { Object result = read(0); space(); if (pos != input.length()) throw new IllegalArgumentException("Extra JSON"); return result; }
    }
    static String quote(String value) {
        if (value.getBytes(StandardCharsets.UTF_8).length > maxStringBytes) throw new IllegalArgumentException("String limit");
        StringBuilder result = new StringBuilder("\"");
        for (char c : value.toCharArray()) { if (c == '"' || c == '\\') result.append('\\').append(c); else if (c < 32) result.append(String.format("\\u%04x", (int)c)); else result.append(c); }
        return result.append('"').toString();
    }
    static String dump(Object value, int depth) {
        if (depth > maxDepth) throw new IllegalArgumentException("Output depth limit");
        if (value == null) return "null";
        if (value instanceof String) return quote((String)value);
        if (value instanceof Number) { if (!Double.isFinite(((Number)value).doubleValue())) throw new IllegalArgumentException("Non-finite number"); return value.toString(); }
        if (value instanceof Boolean) return value.toString();
        StringBuilder result = new StringBuilder();
        if (value instanceof List) {
            result.append('['); boolean first = true;
            for (Object entry : (List<?>)value) { if (!first) result.append(','); first = false; result.append(dump(entry, depth + 1)); if (result.length() > maxBytes) throw new IllegalArgumentException("Output size limit"); }
            result.append(']');
        } else if (value instanceof Map) {
            result.append('{'); boolean first = true;
            for (Map.Entry<?,?> entry : ((Map<?,?>)value).entrySet()) { if (!first) result.append(','); first = false; result.append(quote((String)entry.getKey())).append(':').append(dump(entry.getValue(), depth + 1)); if (result.length() > maxBytes) throw new IllegalArgumentException("Output size limit"); }
            result.append('}');
        } else throw new IllegalArgumentException("Cannot encode value");
        return result.toString();
    }
    @SuppressWarnings("unchecked") static Map<String,Object> object(Object value) { return (Map<String,Object>)value; }
    @SuppressWarnings("unchecked") static List<Object> array(Object value) { return (List<Object>)value; }
    static Object decode(Object value, Object type) {
        if (type instanceof String) {
            switch ((String)type) {
                case "int64": return Long.valueOf((String)object(value).get("$int64"));
                case "int32": return Integer.valueOf(Math.toIntExact(((Number)value).longValue()));
                case "float64": return Double.valueOf(((Number)value).doubleValue());
                default: return value;
            }
        }
        Map<String,Object> t = object(type); String kind = (String)t.get("kind");
        if (kind.equals("nullable")) return value == null ? null : decode(value, t.get("value"));
        if (kind.equals("record")) { Map<String,Object> output = new LinkedHashMap<>(); for (Map.Entry<String,Object> field : object(t.get("fields")).entrySet()) output.put(field.getKey(), decode(object(value).get(field.getKey()), field.getValue())); return output; }
        List<Object> values = array(value); Object item = t.get("items");
        if (kind.equals("array")) { List<Object> output = new ArrayList<>(); for (Object v : values) output.add(decode(v, item)); return output; }
        if (kind.equals("linked_list")) { ListNode<Object> head = null; for (int i = values.size() - 1; i >= 0; i--) head = new ListNode<>(decode(values.get(i), item), head); return head; }
        if (kind.equals("binary_tree")) {
            if (values.isEmpty()) return null;
            TreeNode<Object> root = new TreeNode<>(decode(values.get(0), item)); List<TreeNode<Object>> queue = new ArrayList<>(); queue.add(root); int cursor = 0, index = 1;
            while (cursor < queue.size() && index < values.size()) {
                TreeNode<Object> node = queue.get(cursor++);
                if (index < values.size() && values.get(index) != null) { node.left = new TreeNode<>(decode(values.get(index), item)); queue.add(node.left); } index++;
                if (index < values.size() && values.get(index) != null) { node.right = new TreeNode<>(decode(values.get(index), item)); queue.add(node.right); } index++;
            }
            return root;
        }
        throw new IllegalArgumentException("Unsupported type");
    }
    static Object encode(Object value, Object type) { return encode(value, type, Collections.newSetFromMap(new IdentityHashMap<>()), 0, new int[]{0}); }
    static Object encode(Object value, Object type, Set<Object> active, int depth, int[] budget) {
        if (++budget[0] > maxElements || depth > maxDepth) throw new IllegalArgumentException("Output complexity limit");
        if (type instanceof String) {
            switch ((String)type) {
                case "void": return null;
                case "null": if (value != null) throw new IllegalArgumentException("Expected null"); return null;
                case "int64": if (!(value instanceof Long)) throw new IllegalArgumentException("Expected long"); return Collections.singletonMap("$int64", value.toString());
                case "int32": if (!(value instanceof Integer)) throw new IllegalArgumentException("Expected int"); break;
                case "boolean": if (!(value instanceof Boolean)) throw new IllegalArgumentException("Expected boolean"); break;
                case "string": if (!(value instanceof String)) throw new IllegalArgumentException("Expected string"); break;
                case "float64": if (!(value instanceof Number) || !Double.isFinite(((Number)value).doubleValue())) throw new IllegalArgumentException("Expected finite number"); break;
                default: throw new IllegalArgumentException("Unsupported scalar");
            }
            return value;
        }
        Map<String,Object> t = object(type); String kind = (String)t.get("kind");
        if (kind.equals("nullable")) return value == null ? null : encode(value, t.get("value"), active, depth + 1, budget);
        if (!active.add(value)) throw new IllegalArgumentException("Cyclic output");
        try {
            if (kind.equals("record")) {
                Map<String,Object> fields = object(t.get("fields")), data = object(value), result = new LinkedHashMap<>();
                if (!data.keySet().equals(fields.keySet())) throw new IllegalArgumentException("Record fields differ");
                for (Map.Entry<String,Object> field : fields.entrySet()) result.put(field.getKey(), encode(data.get(field.getKey()), field.getValue(), active, depth + 1, budget));
                return result;
            }
            List<Object> result = new ArrayList<>(); Object item = t.get("items");
            if (kind.equals("array")) {
                if (value instanceof List) { for (Object v : (List<?>)value) result.add(encode(v, item, active, depth + 1, budget)); }
                else if (value != null && value.getClass().isArray()) { for (int i = 0; i < java.lang.reflect.Array.getLength(value); i++) result.add(encode(java.lang.reflect.Array.get(value, i), item, active, depth + 1, budget)); }
                else throw new IllegalArgumentException("Expected array/list");
                return result;
            }
            Set<Object> seen = Collections.newSetFromMap(new IdentityHashMap<>());
            if (kind.equals("linked_list")) {
                for (ListNode<?> node = (ListNode<?>)value; node != null; node = node.next) { if (!seen.add(node) || seen.size() > maxElements) throw new IllegalArgumentException("Cyclic or oversized list"); result.add(encode(node.val, item, active, depth + 1, budget)); }
                return result;
            }
            if (kind.equals("binary_tree")) {
                if (value == null) return result;
                List<TreeNode<?>> queue = new ArrayList<>(); queue.add((TreeNode<?>)value); int cursor = 0;
                while (cursor < queue.size()) {
                    TreeNode<?> node = queue.get(cursor++); if (node == null) { result.add(null); continue; }
                    if (!seen.add(node) || seen.size() > maxElements) throw new IllegalArgumentException("Cyclic or oversized tree");
                    result.add(encode(node.val, item, active, depth + 1, budget)); queue.add(node.left); queue.add(node.right);
                }
                while (!result.isEmpty() && result.get(result.size() - 1) == null) result.remove(result.size() - 1);
                return result;
            }
            throw new IllegalArgumentException("Unsupported compound type");
        } finally { active.remove(value); }
    }
    static Object input() throws IOException {
        byte[] raw = System.in.readNBytes(maxBytes + 1); if (raw.length > maxBytes) throw new IllegalArgumentException("Input byte limit");
        return new Parser(new String(raw, StandardCharsets.UTF_8)).parse();
    }
    static void output(Object envelope) throws IOException {
        byte[] raw = dump(envelope, 0).getBytes(StandardCharsets.UTF_8); if (raw.length > maxBytes) throw new IllegalArgumentException("Output byte limit");
        Files.write(Path.of("result.json"), raw);
    }
}
