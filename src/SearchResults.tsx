import { Button } from "./components/ui/button";
import { highlightSearchText, searchDocuments, searchTerms } from "./search";
import type { WritingDoc } from "./types";

type SearchResultsProps = {
  docs: WritingDoc[];
  query: string;
  onSelect: (docId: string, term?: string) => void;
};

export default function SearchResults({
  docs,
  query,
  onSelect,
}: SearchResultsProps) {
  const terms = searchTerms(query);
  const results = searchDocuments(docs, query);
  const highlight = (text: string) =>
    highlightSearchText(text, terms).map((part, index) =>
      part.match ? <mark key={index}>{part.text}</mark> : part.text,
    );

  return (
    <div className="search-results" aria-label="Document search results">
      {results.length ? (
        results.map(({ doc, snippet, term }) => (
          <Button
            variant="ghost"
            className="search-result-document h-auto items-start justify-start whitespace-normal"
            key={doc.id}
            type="button"
            onClick={() => onSelect(doc.id, term)}
          >
            <span className="search-result-title">{highlight(doc.title)}</span>
            {snippet && (
              <span className="search-result-snippet">
                {highlight(snippet)}
              </span>
            )}
            {doc.folder && (
              <span className="search-result-path">{doc.folder}</span>
            )}
          </Button>
        ))
      ) : (
        <p className="search-empty" role="status">
          No matching documents
        </p>
      )}
    </div>
  );
}
